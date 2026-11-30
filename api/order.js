
/** 餘有榮焉訂單 API：與 admin.html 配套，部署前須完成整合測試。 */
const SPREADSHEET_ID = process.env.GOOGLE_SPREADSHEET_ID || '1ZQrN--Rp703JXXXfBJECKE5L_z2Td2ZvompWXVD7K5c';
const ORIGIN = process.env.ALLOWED_ORIGIN || 'https://michelleyang586-png.github.io';
const DEFAULTS = Object.freeze({ price:400, boxesPerPiece:4, shippingPerPiece:150, pickupShipping:0 });
const TABS = Object.freeze({orders:'訂單總表',details:'配送明細',payments:'收款紀錄',settings:'系統設定'});
const header = (res) => {res.setHeader('Access-Control-Allow-Origin',ORIGIN);res.setHeader('Vary','Origin');res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS');res.setHeader('Access-Control-Allow-Headers','Content-Type, Authorization, X-Admin-Password, X-Admin-Session');res.setHeader('Cache-Control','no-store');};
const send = (res,code,obj) => res.status(code).json(obj);
const safeStr = (v,max=150) => typeof v==='string' ? v.trim().slice(0,max) : '';
const positiveInt = v => Number.isSafeInteger(Number(v)) && Number(v)>0 && Number(v)<=10000 ? Number(v) : null;
const numeric = v => Number.isFinite(Number(v)) && Number(v)>=0 ? Number(v) : null;
const nowTW = () => new Date().toLocaleString('sv-SE',{timeZone:'Asia/Taipei'}).replace(' ','T');
// 本島宅配費率不適用離島；地址無法辨識時先聯繫客服，不以 0 元或本島費率建單。
function validateMainlandAddress(address, index) {
  const compact = address.normalize('NFKC').replace(/[\s\u3000-]/g, '').replace(/臺/g, '台');
  const offshore = /澎湖|金門|連江|馬祖|小琉球|琉球鄉|綠島|蘭嶼|烏坵|烈嶼|東引|莒光|南竿|北竿|東沙|南沙/;
  if (offshore.test(compact)) {
    throw Object.assign(new Error(`第 ${index + 1} 筆為離島配送，無法套用台灣本島新竹貨運費率；請先聯繫我們確認運費及配送方式。`), {status:400});
  }
  // 接受常見國別及郵遞區號前綴；要求完整縣市，以免漏判只填鄉鎮的地址。
  const local = compact.replace(/^(?:(?:中華民國|台灣省|台灣)|(?:\d{3,6})){0,3}/, '');
  const mainland = /^(?:台北市|新北市|桃園市|台中市|台南市|高雄市|基隆市|新竹市|嘉義市|新竹縣|苗栗縣|彰化縣|南投縣|雲林縣|嘉義縣|屏東縣|宜蘭縣|花蓮縣|台東縣)/;
  if (!mainland.test(local)) {
    throw Object.assign(new Error(`第 ${index + 1} 筆宅配地址請填寫完整縣市、鄉鎮市區與地址；目前線上運費僅適用新竹貨運配送台灣本島，離島請先聯繫我們。`), {status:400});
  }
}
const shippingNotice = (config) => `新竹貨運配送台灣本島，每 1～${config.boxesPerPiece} 盒運費 NT$${config.shippingPerPiece}，超過依件數計費；不同收件地址分別計算。離島配送請先聯繫我們。`;
function calculate(lines,settings=DEFAULTS){
  if(!Array.isArray(lines)||lines.length<1||lines.length>30) throw new Error('配送明細需有 1 至 30 筆');
  const normalized = lines.map((line,i)=>{
    const type=safeStr(line.type,8), qty=positiveInt(line.qty);
    if(!['自取','宅配'].includes(type)||!qty) throw new Error(`第 ${i+1} 筆配送方式或盒數不正確`);
    const name=safeStr(line.name,60),phone=safeStr(line.phone,30),address=safeStr(line.address,200);
    if(type==='宅配'&&(!name||!phone||!address)) throw new Error(`第 ${i+1} 筆收件資訊不完整`);
    if(type==='宅配') validateMainlandAddress(address,i);
    const pieces=type==='宅配'?Math.ceil(qty/settings.boxesPerPiece):0;
    const shipping=type==='宅配'?pieces*settings.shippingPerPiece:settings.pickupShipping;
    return {type,qty,name,phone,address:type==='宅配'?address:'',pieces,shipping,goods:qty*settings.price,note:safeStr(line.note,300),requestedDate:safeStr(line.requestedDate,20),requestedTime:safeStr(line.requestedTime,40)};
  });
  const boxes=normalized.reduce((s,x)=>s+x.qty,0), goods=normalized.reduce((s,x)=>s+x.goods,0), shipping=normalized.reduce((s,x)=>s+x.shipping,0);
  return {lines:normalized,boxes,goods,shipping,total:goods+shipping};
}
async function accessToken(){
  const email=process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,key=process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g,'\n');
  if(!email||!key) throw new Error('缺少 Google 服務帳號環境變數');
  const {createSign}=require('node:crypto'), t=Math.floor(Date.now()/1000);
  const a=Buffer.from(JSON.stringify({alg:'RS256',typ:'JWT'})).toString('base64url');
  const b=Buffer.from(JSON.stringify({iss:email,scope:'https://www.googleapis.com/auth/spreadsheets',aud:'https://oauth2.googleapis.com/token',iat:t,exp:t+3600})).toString('base64url');
  const s=createSign('RSA-SHA256');s.update(`${a}.${b}`);
  const r=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:`${a}.${b}.${s.sign(key,'base64url')}`})});
  const d=await r.json();if(!r.ok||!d.access_token)throw new Error('Google 授權失敗');return d.access_token;
}
async function sheets(token,path,method='GET',body){
  const r=await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${SPREADSHEET_ID}${path.startsWith(':') || path.startsWith('?') ? '' : '/'}${path}`,{method,headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const d=await r.json();if(!r.ok)throw new Error(`Google Sheets ${r.status}: ${JSON.stringify(d).slice(0,250)}`);return d;
}
const range = (s) => `values/${encodeURIComponent(s)}`;
const read = async (t,s) => (await sheets(t,range(s))).values||[];
async function append(t,tab,rows){return sheets(t,`${range(`${tab}!A:Z`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,'POST',{values:rows});}
async function settings(t){
  const rows=await read(t,`${TABS.settings}!A1:B20`),map=Object.fromEntries(rows.slice(1).map(r=>[r[0],r[1]]));
  const price=positiveInt(map['砂糖橘每盒售價']),boxesPerPiece=positiveInt(map['每件最多盒數']);
  const shippingPerPiece=numeric(map['每件宅配運費']),pickupShipping=numeric(map['自取運費']);
  if(!price||!boxesPerPiece||shippingPerPiece===null||pickupShipping===null) throw new Error('系統設定內容不完整，請檢查 A1:B5');
  return {price,boxesPerPiece,shippingPerPiece,pickupShipping,shippingNotice:shippingNotice({boxesPerPiece,shippingPerPiece})};
}
// 管理動作依「配送編號」定位，不依試算表列號，避免排序後誤改他人訂單。
const sheetCol=(n)=>{let x=n+1,s='';while(x){x--;s=String.fromCharCode(65+x%26)+s;x=Math.floor(x/26)}return s};
async function updateCells(t,updates){
  if(!updates.length)return;
  return sheets(t,'values:batchUpdate','POST',{valueInputOption:'RAW',data:updates.map(x=>({range:`'${x.tab}'!${sheetCol(x.col)}${x.row}`,values:[[x.value]]}))});
}
const httpError=(message,status=400)=>Object.assign(new Error(message),{status});
const isoDate=(v)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v+'T00:00:00Z'));
async function manageDelivery(t,body){
  const detailId=safeStr(body.detailId,80),operation=body.action;
  if(!detailId)throw httpError('缺少配送編號');
  const [details,payments,orders]=await Promise.all([read(t,'配送明細!A2:S'),read(t,'收款紀錄!A2:L'),read(t,'訂單總表!A2:U')]);
  const i=details.findIndex(r=>r[0]===detailId);
  if(i<0)throw httpError('找不到此配送明細',404);
  const d=details[i],row=i+2,orderId=d[1],payIndex=payments.findIndex(r=>r[2]===detailId);
  const ts=nowTW(),changes=[];
  const change=(tab,r,c,v)=>changes.push({tab,row:r,col:c,value:v});
  let result={detailId,orderId};
  if(operation==='setShipDate'){
    if(d[13]==='已出貨')throw httpError('已出貨的配送明細不可修改日期');
    const date=safeStr(body.shipDate,10);
    if(date&&!isoDate(date))throw httpError('出貨日期格式錯誤');
    change(TABS.details,row,11,date);change(TABS.details,row,13,date?'待出貨':'待安排');
    change(TABS.details,row,18,ts);result.shipDate=date;
  }else if(operation==='markPaid'){
    if(payIndex<0)throw httpError('找不到此配送的收款紀錄，請先人工核對');
    const p=payments[payIndex],pr=payIndex+2,due=Number(p[4]),oldPaid=Number(p[6]||0);
    if(!Number.isFinite(due)||due<0||!Number.isFinite(oldPaid))throw httpError('收款金額資料不正確');
    const paid=body.paid===true?due:body.paid===false?0:null;
    if(paid===null)throw httpError('收款狀態必須指定 true 或 false');
    if(body.paid===false&&d[13]==='已出貨'&&d[4]==='宅配')throw httpError('宅配已出貨，不可直接取消收款，請先核對');
    change(TABS.payments,pr,6,paid);change(TABS.payments,pr,7,paid===due?'已收款':'待收款');
    change(TABS.payments,pr,9,paid===due?ts:'');change(TABS.payments,pr,11,ts);
    result.paid=paid;result.due=due;
  }else if(operation==='markShipped'){
    if(typeof body.shipped!=='boolean')throw httpError('出貨狀態必須指定 true 或 false');
    if(body.shipped){
      if(!d[11])throw httpError('請先安排出貨日期');
      // 宅配未收款可由管理員確認後出貨；收款狀態保持原樣，以利追蹤。
      if(d[4]==='宅配' && payIndex<0)throw httpError('宅配缺少收款紀錄，請先核對');
    }
    change(TABS.details,row,12,body.shipped?ts.slice(0,10):'');
    change(TABS.details,row,13,body.shipped?'已出貨':d[11]?'待出貨':'待安排');
    change(TABS.details,row,18,ts);result.shipped=body.shipped;
  }else throw httpError('不支援的管理操作',404);
  // 先更新目標資料，成功後再同步訂單總表的摘要欄位。
  await updateCells(t,changes);
  const oi=orders.findIndex(r=>r[0]===orderId);
  if(oi>=0){
    const orderRow=oi+2;
    const all=details.filter(r=>r[1]===orderId);
    if(operation==='markShipped')d[13]=body.shipped?'已出貨':d[11]?'待出貨':'待安排';
    if(operation==='setShipDate'){d[11]=result.shipDate;d[13]=result.shipDate?'待出貨':'待安排'}
    if(operation==='markPaid')payments[payIndex][6]=result.paid;
    const related=payments.filter(r=>r[1]===orderId);
    const due=related.reduce((s,r)=>s+Number(r[4]||0),0),paid=related.reduce((s,r)=>s+Number(r[6]||0),0);
    const payStatus=paid>=due?'已收款':paid>0?'部分收款':'待收款';
    const shipStatus=all.every(r=>r[13]==='已出貨')?'已完成':all.some(r=>r[13]==='已出貨')?'部分出貨':all.every(r=>r[11])?'已安排':'待安排';
    try{await updateCells(t,[{tab:TABS.orders,row:orderRow,col:12,value:payStatus},{tab:TABS.orders,row:orderRow,col:15,value:shipStatus},{tab:TABS.orders,row:orderRow,col:18,value:ts}]);}
    catch(e){throw httpError('配送/收款明細已更新，但訂單總表摘要同步失敗，請重新整理並人工核對：'+e.message,503)}
  }
  return result;
}
// 自取拆批：同一訂單的配送及收款明細拆成兩筆；原訂單總數、總金額不變。
// 僅允許尚未交貨、尚未收款的自取明細，避免動到既有會計紀錄。
async function splitPickup(t, body) {
  const detailId = safeStr(body.detailId,80);
  const splitQty = positiveInt(body.splitQty);
  if (!detailId || !splitQty) throw httpError('請提供配送編號及拆出盒數');
  const [details,payments,orders] = await Promise.all([
    read(t,'配送明細!A2:S'),read(t,'收款紀錄!A2:L'),read(t,'訂單總表!A2:U')
  ]);
  const i=details.findIndex(r=>r[0]===detailId);
  if(i<0) throw httpError('找不到配送明細，請重新整理',404);
  const d=details[i], orderId=d[1], qty=Number(d[7]);
  if(d[4]!=='自取') throw httpError('只有自取訂單可以拆批');
  if(d[13]==='已出貨'||d[12]) throw httpError('此批已交貨，不可拆分');
  if(!Number.isSafeInteger(qty)||qty<=1||splitQty>=qty) throw httpError('拆出盒數必須大於 0，且小於尚未交貨盒數');
  const pi=payments.findIndex(r=>r[2]===detailId);
  if(pi<0) throw httpError('找不到對應收款紀錄，請人工核對');
  const p=payments[pi], oldDue=Number(p[4]), oldPaid=Number(p[6]||0);
  if(oldPaid!==0 || p[7]==='已收款') throw httpError('已有收款紀錄，請勿拆分');
  if(!Number.isSafeInteger(oldDue)||oldDue<0||Number(d[10]||0)!==0) throw httpError('自取金額異常，請人工核對');
  if(!orders.some(r=>r[0]===orderId)) throw httpError('找不到原訂單，請人工核對');
  // 以原明細應收金額按盒數比例拆分，兼容歷史售價；不得改動訂單總額。
  const newDue=Math.round(oldDue*splitQty/qty), remainDue=oldDue-newDue;
  const remainingQty=qty-splitQty, ts=nowTW();
  const existingIds=new Set(details.map(r=>r[0]));
  let newDetailId=id('DL');
  while(existingIds.has(newDetailId)) newDetailId=id('DL');
  const newPaymentId=id('PY');
  const nd=Array.from({length:19},(_,n)=>d[n]??'');
  nd[0]=newDetailId;nd[7]=splitQty;nd[8]=0;nd[9]=0;nd[10]=0;
  nd[11]='';nd[12]='';nd[13]='待安排';nd[18]=ts;
  const np=Array.from({length:12},(_,n)=>p[n]??'');
  np[0]=newPaymentId;np[2]=newDetailId;np[4]=newDue;np[6]=0;np[7]='待收款';np[8]='';np[9]='';np[10]='';np[11]=ts;
  const meta=await sheets(t,'?fields=sheets(properties(sheetId,title))');
  const ids=Object.fromEntries((meta.sheets||[]).map(s=>[s.properties.title,s.properties.sheetId]));
  for(const tab of [TABS.details,TABS.payments]) if(ids[tab]===undefined) throw httpError('缺少工作表：'+tab,500);
  const val=v=>({userEnteredValue:typeof v==='number'?{numberValue:v}:{stringValue:String(v??'')}});
  const update=(sheetId,rowIndex,col,value)=>({updateCells:{range:{sheetId,startRowIndex:rowIndex,endRowIndex:rowIndex+1,startColumnIndex:col,endColumnIndex:col+1},rows:[{values:[val(value)]}],fields:'userEnteredValue'}});
  const appendRows=(sheetId,rows)=>({appendCells:{sheetId,rows:rows.map(r=>({values:r.map(val)})),fields:'userEnteredValue'}});
  // 一個 Google Sheets batchUpdate 呼叫處理全部變更，避免拆批後盒數或金額只更新一半。
  const requests=[
    update(ids[TABS.details],i+1,7,remainingQty),
    update(ids[TABS.details],i+1,18,ts),
    update(ids[TABS.payments],pi+1,4,remainDue),
    update(ids[TABS.payments],pi+1,11,ts),
    appendRows(ids[TABS.details],[nd]),
    appendRows(ids[TABS.payments],[np])
  ];
  try { await sheets(t,':batchUpdate','POST',{requests}); }
  catch(e) { throw httpError('拆批寫入結果不明，請重新整理核對，勿立即重試：'+e.message,503); }
  return {orderId,detailId,newDetailId,remainingQty,splitQty,remainDue,newDue};
}

// LINE access token 必須由 LINE 官方 verify API 驗證，絕不相信前端自行傳來的 userId。
async function verifiedLineUser(req){
  const token=(req.headers.authorization||'').match(/^Bearer (.+)$/i)?.[1];
  if(!token)throw Object.assign(new Error('需要 LINE 登入'),{status:401});
  const channel=process.env.LINE_LOGIN_CHANNEL_ID||'2009767596';
  const vr=await fetch('https://api.line.me/oauth2/v2.1/verify?access_token='+encodeURIComponent(token));
  if(!vr.ok)throw httpError('LINE 登入已失效',401);
  const v=await vr.json();
  if(String(v.client_id)!==String(channel))throw httpError('LINE 登入來源不正確',401);
  const r=await fetch('https://api.line.me/v2/profile',{headers:{Authorization:`Bearer ${token}`}});
  if(!r.ok)throw httpError('LINE 無法取得使用者資訊',401);
  const p=await r.json();if(!p.userId)throw httpError('LINE 驗證失敗',401);return p;
}
async function requireAdmin(req) {
  const sessionToken = req.headers['x-admin-session'];

  if (typeof sessionToken === 'string' && sessionToken) {
  const session = verifyAdminSession(sessionToken);
  const user = await verifiedLineUser(req);

  if (session.lineUserId !== user.userId) {
    throw httpError('管理員 LINE 身分不符，請重新登入', 401);
  }

  return session;
}

  const expected = process.env.ADMIN_PASSWORD;
  const supplied = req.headers['x-admin-password'];

  if (!expected) {
    throw httpError('尚未設定管理員密碼', 503);
  }

  if(typeof supplied!=='string'||supplied!==expected)
  throw httpError('管理員密碼不正確',401);

const user = await verifiedLineUser(req);

return {
  role: 'admin',
  userId: user.userId,
  displayName: user.displayName,
  lineUserId: user.userId
};
}

const crypto = require('node:crypto');

const ADMIN_SESSION_SECONDS = 7 * 24 * 60 * 60;

function createAdminSession(lineUserId) {
  const expires = Math.floor(Date.now() / 1000) + ADMIN_SESSION_SECONDS;

  const payload = Buffer.from(JSON.stringify({
    uid: lineUserId,
    exp: expires
  })).toString('base64url');

  const secret = process.env.ADMIN_SESSION_SECRET;

  if (!secret) {
    throw httpError('尚未設定管理員登入金鑰', 503);
  }

  const signature = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('base64url');

  return {
    token: `${payload}.${signature}`,
    expires
  };
}

function verifyAdminSession(token) {
  const secret = process.env.ADMIN_SESSION_SECRET;

  if (!secret || typeof token !== 'string') {
    throw httpError('管理員登入已失效，請重新登入', 401);
  }

  const parts = token.split('.');

  if (parts.length !== 2) {
    throw httpError('管理員登入憑證無效', 401);
  }

  const [payload, signature] = parts;

  const expected = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest();

  let supplied;

  try {
    supplied = Buffer.from(signature, 'base64url');
  } catch {
    throw httpError('管理員登入憑證無效', 401);
  }

  if (
    supplied.length !== expected.length ||
    !crypto.timingSafeEqual(supplied, expected)
  ) {
    throw httpError('管理員登入憑證無效', 401);
  }

  let data;

  try {
    data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw httpError('管理員登入憑證無效', 401);
  }

  if (
    typeof data.uid !== 'string' ||
    !data.uid ||
    !Number.isSafeInteger(data.exp) ||
    data.exp <= Math.floor(Date.now() / 1000)
  ) {
    throw httpError('管理員登入已過期，請重新登入', 401);
  }

  return { role: 'admin', lineUserId: data.uid };
}
function id(prefix){
  if(prefix === 'SO'){
    // 單一訂單編號：台灣日期 + 4 碼英數字（排除易混淆的 0/O、1/I）。
    const date = nowTW().slice(0,10).replace(/-/g,'');
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const {randomInt} = require('node:crypto');
    let suffix = '';
    for(let i=0;i<4;i++) suffix += alphabet[randomInt(alphabet.length)];
    return `SO${date}-${suffix}`;
  }
  // 配送與收款明細編號完全沿用舊版。
  return `${prefix}${new Date().toISOString().slice(0,10).replace(/-/g,'')}-${require('node:crypto').randomBytes(5).toString('hex').toUpperCase()}`;
}
// 雙編號採分階段啟用：未設定 ENABLE_DUAL_ORDER_IDS=true 時，完整沿用原有流程。
// 啟用前必須完成 Apps Script 編號服務、URL 與整合測試。
const dualIdsEnabled = () => process.env.ENABLE_DUAL_ORDER_IDS === 'true';
async function allocateDualOrderIds() {
  const url = process.env.ORDER_NUMBER_SERVICE_URL;
  const secret = process.env.ORDER_API_SECRET;
  if (!url || !secret || !/^https:\/\/script\.google\.com\//.test(url)) {
    throw httpError('雙編號服務尚未正確設定，訂單未建立', 503);
  }
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {'Content-Type': 'text/plain;charset=utf-8'},
      body: JSON.stringify({action:'allocate', secret, year:'26'}),
      signal: AbortSignal.timeout(20000)
    });
  } catch (error) {
    throw httpError('編號服務暫時無法連線，訂單未建立；請稍後再試', 503);
  }
  let data;
  try { data = await response.json(); }
  catch { throw httpError('編號服務回應格式不正確，訂單未建立', 503); }
  if (!response.ok || data.status !== 'success' ||
      !/^SO-26\d{5}$/.test(data.internalOrderId || '') ||
      !/^SO-26[A-HJ-NP-Z2-9]{5}$/.test(data.publicOrderId || '')) {
    throw httpError('編號服務回傳異常，訂單未建立', 503);
  }
  return {internalOrderId:data.internalOrderId, publicOrderId:data.publicOrderId};
}
function buildRows(payload,calc,source,lineUser,assignedIds=null){
  const ts=nowTW(),oid=assignedIds?.internalOrderId || id('SO'),buyer=safeStr(payload.buyerName,60),phone=safeStr(payload.buyerPhone,30);
  if(!buyer||!phone)throw new Error('訂購人姓名與電話不可空白');
const order = [
  oid, ts, source,
  source === 'LINE' ? (lineUser?.displayName || '') : '',
  source === 'LINE' ? (lineUser?.userId || '') : '',
  buyer, phone, calc.boxes, calc.goods, calc.shipping, calc.total,
  '分項收款', '待收款', '', '', '待安排',
  safeStr(payload.note, 500), '', ts,
  source === '後台手動輸入' ? (lineUser?.userId || '') : '',
  source === '後台手動輸入' ? (lineUser?.displayName || '') : '',
  // V 欄：公開訂單編號；W 欄：抽獎資格（目前不自動判定）
  ...(assignedIds ? [assignedIds.publicOrderId, ''] : [])
];

const details = [], payments = [];
  for(const line of calc.lines){
    const did=id('DL'),payid=id('PY'),due=line.goods+line.shipping;
    details.push([did,oid,line.name,line.phone,line.type,line.address,'砂糖橘 5台斤／盒',line.qty,line.pieces,line.type==='宅配'?line.pieces?line.shipping/line.pieces:0:0,line.shipping,'','','待安排','',line.requestedDate,line.requestedTime,line.note,ts]);
    payments.push([payid,oid,did,line.type==='宅配'?'宅配預付':'自取貨款',due,line.type==='宅配'?'銀行轉帳':'現場付款或銀行轉帳',0,'待收款','','','',ts]);
  }
  return {oid,order,details,payments};
}
// 注意：Sheets 跨分頁寫入不是交易；出錯時回傳「待人工核對」，避免誤報完成。
async function createOrder(t,payload,source,user){
  const config=await settings(t),calc=calculate(payload.deliveries,config);
  const assignedIds=dualIdsEnabled()?await allocateDualOrderIds():null;
  const rows=buildRows(payload,calc,source,user,assignedIds);
  if(!assignedIds){
    // 先比對訂單總表已存在的編號，碰撞時重新產生。
    // 注意：Sheets 沒有唯一鍵，極少數同時送單仍可能競爭；正式上線前須測試。
    const existing = new Set((await read(t,'訂單總表!A2:A')).map(r=>String(r[0]||'')));
    let attempts = 0;
    while(existing.has(rows.oid) && attempts < 30){
      rows.oid = id('SO');
      rows.order[0] = rows.oid;
      for(const detail of rows.details) detail[1] = rows.oid;
      for(const payment of rows.payments) payment[1] = rows.oid;
      attempts++;
    }
    if(existing.has(rows.oid)) throw httpError('訂單編號暫時無法產生，請稍後再試',503);
  }
  // 一次提交三張表的新增列，避免分開呼叫造成部分寫入。
  // appendCells 的 sheetId 由工作表 metadata 查得，不依賴分頁順序。
  const meta=await sheets(t,'?fields=sheets(properties(sheetId,title))');
  const ids=Object.fromEntries((meta.sheets||[]).map(s=>[s.properties.title,s.properties.sheetId]));
  const requests=[[TABS.orders,[rows.order]],[TABS.details,rows.details],[TABS.payments,rows.payments]].map(([tab,values])=>{
    if(ids[tab]===undefined)throw httpError(`找不到工作表：${tab}`,500);
    return {appendCells:{sheetId:ids[tab],rows:values.map(row=>({values:row.map(value=>({userEnteredValue:typeof value==='number'?{numberValue:value}:{stringValue:String(value??'')}}))})),fields:'userEnteredValue'}};
  });
  try{await sheets(t,':batchUpdate','POST',{requests});}
  catch(e){throw httpError(`訂單 ${rows.oid} 寫入結果不明，請先人工核對，不要重複送單：${e.message}`,503);}
  return {orderId:assignedIds?.publicOrderId || rows.oid,
    ...(assignedIds?{internalOrderId:rows.oid,publicOrderId:assignedIds.publicOrderId}:{}),
    boxes:calc.boxes,goods:calc.goods,shipping:calc.shipping,total:calc.total};
}
// 訂單通知：預設 OFF；TEST 僅允許測試帳號本人建立的 LINE 訂單；LIVE 開放所有 LINE 顧客。
async function notifyLineOrder(user, result, payload) {
  const mode = String(process.env.LINE_ORDER_NOTIFY_MODE || 'OFF').trim().toUpperCase();
  if (mode === 'OFF') { console.info('[LINE_NOTIFY] skipped: OFF'); return; }
  if (!['TEST', 'LIVE'].includes(mode)) { console.warn('[LINE_NOTIFY] skipped: invalid mode'); return; }

  const userId = user?.userId;
  const testUserId = String(process.env.LINE_ORDER_TEST_USER_ID || '').trim();
  if (mode === 'TEST' && (!testUserId || userId !== testUserId)) {
    console.info('[LINE_NOTIFY] skipped: not test user');
    return;
  }
  if (!/^U[0-9a-f]{32}$/i.test(userId || '')) {
    console.warn('[LINE_NOTIFY] skipped: invalid LINE user ID');
    return;
  }
  const token = String(process.env.LINE_CHANNEL_ACCESS_TOKEN || '').trim();
  if (!token) { console.error('[LINE_NOTIFY] failed: missing channel access token'); return; }

  const lines = Array.isArray(payload?.deliveries) ? payload.deliveries : [];
  const buyerName = safeStr(payload?.buyerName, 60) || '未提供';
  const buyerPhone = safeStr(payload?.buyerPhone, 30) || '未提供';
  const money = n => Number(n || 0).toLocaleString('en-US');
  const pickupAddress = '苗栗縣公館鄉館東村和東街2鄰46號';
  const deliveryDetails = lines.flatMap((line, index) => {
    const qty = Number(line?.qty || 0);
    const isShipping = line?.type === '宅配';
    const multiple = lines.length > 1;
    const detail = [];
    if (multiple) detail.push(`📦 配送 ${index + 1}｜${isShipping ? '新竹貨運宅配' : '公館自取'}｜${qty} 盒`);
    else detail.push(`🚚 取貨方式｜${isShipping ? '新竹貨運宅配' : '公館自取'}`);
    if (isShipping) {
      const receiver = safeStr(line?.name, 60) || buyerName;
      const phone = safeStr(line?.phone, 30) || buyerPhone;
      const address = safeStr(line?.address, 200) || '未提供';
      detail.push(
        `👤 收件人｜${receiver}`,
        `📞 收件電話｜${phone}`,
        `🏠 收件地址｜${address}`
      );
    } else {
      detail.push(
        `🏡 取貨地址｜${pickupAddress}`,
        '📍 取貨地點｜https://maps.app.goo.gl/pWkTmtfrxMaxY6MA8?g_st=ic',
        '📅 取貨時間｜另行通知預約'
      );
    }
    return [...detail, ''];
  });
  const message = [
    '🍊【餘有榮焉｜砂糖橘預購登記成功】',
    '感謝您的預購！💛',
    '',
    `📋 訂單編號｜${result.orderId}`,
    ...(safeStr(user?.displayName, 100) ? [`💬 LINE 名稱｜${safeStr(user.displayName, 100)}`] : []),
    `👤 訂購人｜${buyerName}`,
    `📞 訂購電話｜${buyerPhone}`,
    `📦 訂購數量｜${result.boxes} 盒`,
    `💰 商品金額｜NT$ ${money(result.goods)}`,
    `🚚 運費合計｜NT$ ${money(result.shipping)}`,
    `💵 訂單總額｜NT$ ${money(result.total)}`,
    ...(payload.deliveries?.some(line => line.type === '宅配') ? ['🚚 配送範圍｜台灣本島，新竹貨運配送；離島請先聯繫我們。'] : []),
    '',
    ...deliveryDetails,
    '💛 目前不需要付款',
    '待果實成熟並確認供貨後，我們會另行通知付款及取貨／出貨安排。',
    '',
    '🎁 完成後續付款的有效訂單，即可獲得一次抽獎機會。',
    '謝謝您支持餘有榮焉！',
    '有你｜有餘🧡'
  ].join('\n');

  try {
    const response = await fetch('https://api.line.me/v2/bot/message/push', {
      method: 'POST',
      headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
      body: JSON.stringify({to: userId, messages: [{type: 'text', text: message}]}),
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) {
      // 只記錄 HTTP 狀態與 LINE 回應，不記錄 token 或完整個資。
      const errorText = (await response.text()).slice(0, 400);
      console.error(`[LINE_NOTIFY] failed: HTTP ${response.status}; ${errorText}`);
    } else {
      console.info(`[LINE_NOTIFY] sent: mode=${mode}; orderId=${result.orderId}`);
    }
  } catch (error) {
    console.error(`[LINE_NOTIFY] failed: ${error?.name || 'NetworkError'}: ${error?.message || 'unknown'}`);
  }
}

module.exports = async function handler(req, res) {
  header(res);if(req.method==='OPTIONS')return res.status(204).end();
  try{
    const action=req.method==='GET'?req.query?.action:req.body?.action;
    if (req.method === 'POST' && action === 'adminLogin') {
  const user = await requireAdmin(req);
  const session = createAdminSession(user.userId);

  return send(res, 200, {
    status: 'success',
    token: session.token,
    expires: session.expires,
    lineUserId: user.userId,
    lineName: user.displayName
  });
}
    if(req.method==='GET'&&action==='settings'){const t=await accessToken();return send(res,200,{status:'success',settings:await settings(t)});}
    if(req.method==='POST'&&action==='createOrder'){
      // 客戶端必須提供有效 LINE token；管理員電話訂單需同時通過管理員授權。
      const source = req.body?.source === '後台手動輸入'
  ? '後台手動輸入'
  : 'LINE';

let user = null;

if (source === '後台手動輸入') {
  await requireAdmin(req);
  user = await verifiedLineUser(req);
} else {
  user = await verifiedLineUser(req);
}
      const t=await accessToken(),result=await createOrder(t,req.body,source,user);
      // 只有顧客透過 LINE 成功建立的訂單才發送；後台手動訂單不發送。
      if (source === 'LINE') {
        try { await notifyLineOrder(user, result, req.body); }
        catch (error) { console.error('[LINE_NOTIFY] unexpected failure:', error?.message); }
      }
      return send(res,201,{status:'success',...result});
    }
    if(req.method==='GET'&&action==='getOrders'){
      await requireAdmin(req);const t=await accessToken();
      // X 欄（索引 23）：客戶來源，由試算表公式維護；只讀取，不覆寫。
      const [orders,details,payments]=await Promise.all([read(t,'訂單總表!A2:X'),read(t,'配送明細!A2:S'),read(t,'收款紀錄!A2:L')]);
      // 複選下拉選單以逗號分隔；保留分類名稱中的頓號「、」。
      const customerSourcesByOrder = Object.fromEntries(orders.map(row => [
        row[0], [...new Set(String(row[23] || '').split(/[,，\r\n]+/).map(x => x.trim()).filter(Boolean))]
      ]));
      const customerSourceOptions = [...new Set(Object.values(customerSourcesByOrder).flat())]
        .filter(x => x !== '待分類').sort((a,b) => a.localeCompare(b, 'zh-Hant'));
      return send(res,200,{status:'success',orders,details,payments,customerSourcesByOrder,customerSourceOptions,settings:await settings(t)});
    }
    if(req.method==='POST'&&action==='splitPickup'){
      await requireAdmin(req);const t=await accessToken();
      return send(res,200,{status:'success',...await splitPickup(t,req.body||{})});
    }
    if(req.method==='POST'&&['setShipDate','markPaid','markShipped'].includes(action)){
      await requireAdmin(req);const t=await accessToken();
      const result=await manageDelivery(t,req.body||{});
      return send(res,200,{status:'success',...result});
    }
    return send(res,404,{status:'error',message:'此版本尚未提供該功能'});
  }catch(e){return send(res,e.status||((/不正確|不完整|不可空白|需有/.test(e.message))?400:500),{status:'error',message:e.message});}
};
