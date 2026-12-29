'use strict';
const C=require('./materialesProduccionCoreV1'),V=require('./vigenciaComercialCoreV1'),{google}=require('googleapis'),{randomInt}=require('node:crypto');
const ORIGINS=new Set(['https://tiz-publicidad.github.io','https://tiz---app.web.app','https://tiz---app.firebaseapp.com']);
const ident=v=>{if(!/^[\w-]{1,150}$/.test(v||''))throw C.fail('La obra no es válida.',400);return v;};
function sheetId(work){const p=work.gestionSectores?.produccion||{},id=C.text(p.sheetId)||C.text(p.sheetUrl).match(/\/spreadsheets\/d\/([\w-]+)/)?.[1];if(!/^[\w-]{20,150}$/.test(id||''))throw C.fail('La OT todavía no tiene su hoja de producción. Generala desde Drive OT.',422);return id;}
function client(auth){return {sheets:google.sheets({version:'v4',auth}),drive:google.drive({version:'v3',auth})};}
async function access(id,body,email){
 const auth=new google.auth.GoogleAuth({scopes:['https://www.googleapis.com/auth/spreadsheets','https://www.googleapis.com/auth/drive']}),api=client(auth);
 try{await api.drive.files.get({fileId:id,fields:'id',supportsAllDrives:true});}
 catch(err){if(!C.SALES.includes(email)||!body.driveAccessToken)throw C.fail('La automatización no tiene acceso a esta hoja. Ventas debe usar Preparar solapa con su cuenta de Google.',403);const owner=new google.auth.OAuth2();owner.setCredentials({access_token:body.driveAccessToken});const token=await owner.getTokenInfo(body.driveAccessToken);if(![...C.SALES,'giancarlo.pareja@gmail.com'].includes(C.norm(token.email)))throw C.fail('Conectá la cuenta de Google de Ventas para autorizar esta hoja.',403);const credentials=await auth.getCredentials();if(!credentials.client_email)throw C.fail('No se pudo identificar la automatización.');await google.drive({version:'v3',auth:owner}).permissions.create({fileId:id,supportsAllDrives:true,sendNotificationEmail:false,requestBody:{type:'user',role:'writer',emailAddress:credentials.client_email}});}
 if(body.driveAccessToken&&!C.SALES.includes(email))throw C.fail('Producción y Pañol no pueden administrar las protecciones.',403);
 return api;
}
async function ensureEditors(drive,id,emails=[...C.PRODUCTION,...C.STORE,...C.COST_EDITORS,...C.AUTOMATION]){
 const file=(await drive.files.get({fileId:id,supportsAllDrives:true,fields:'owners(emailAddress),capabilities(canShare),permissions(id,type,role,emailAddress,deleted)'})).data;
 if((file.owners||[]).some(o=>[...C.PRODUCTION,...C.STORE].includes(C.norm(o.emailAddress))))throw C.fail('Google no permite bloquear al propietario. Esta hoja debe pertenecer a Ventas o a la automatización para separar los permisos.',422);
 for(const email of emails){const p=(file.permissions||[]).find(p=>!p.deleted&&C.norm(p.emailAddress)===email);if(p&&['owner','organizer','fileOrganizer','writer'].includes(p.role))continue;if(p)await drive.permissions.update({fileId:id,permissionId:p.id,supportsAllDrives:true,requestBody:{role:'writer'}});else await drive.permissions.create({fileId:id,supportsAllDrives:true,sendNotificationEmail:false,requestBody:{type:'user',role:'writer',emailAddress:email}});}
}
async function updateExistingCostAccess(work,{api}={}){
 const id=sheetId({gestionSectores:{produccion:{sheetUrl:work.sheetUrl}}});
 const {sheets,drive}=api||await access(id,{},C.SALES[0]);
 const {data:meta}=await sheets.spreadsheets.get({spreadsheetId:id,fields:'properties(title),sheets(properties(sheetId,title),developerMetadata,protectedRanges)'});
 const number=C.text(meta.properties?.title).match(/\bOT\s*0*(\d+)/i)?.[1];
 if(!number||Number(number)!==Number(C.text(work.ot).match(/\d+/)?.[0]))throw C.fail('La hoja no corresponde a la OT.');
 const tab=meta.sheets?.find(s=>s.properties.title===C.TITLE);
 if(!tab)return false;
 const entry=tab.developerMetadata?.find(d=>d.metadataKey===C.KEY);
 if(!entry)throw C.fail('La solapa de materiales no está administrada por TIZ.');
 const record=JSON.parse(entry.metadataValue);
 if(record.obraId!==work.id)throw C.fail('La solapa está vinculada a otra obra.');
 if((record.version||1)<2)throw C.fail('La solapa necesita la actualización de costos unitarios.');
 const existing=tab.protectedRanges||[];
 const requests=C.protections(tab.properties.sheetId,existing).filter(request=>{
  const protection=(request.updateProtectedRange||request.addProtectedRange).protectedRange;
  return [C.KEY+':ventas',C.KEY+':costos'].includes(protection.description);
 });
 await ensureEditors(drive,id,C.COST_EDITORS);
 await sheets.spreadsheets.batchUpdate({spreadsheetId:id,requestBody:{requests}});
 return true;
}
async function list(db){const [works,quotes]=await Promise.all([db.collection('obras').get(),V.quoteRows(db)]);return {ok:true,obras:works.docs.map(d=>({...d.data(),id:d.id})).filter(w=>V.visible(w,quotes)&&w.revisionVigente!==false&&w.revisionOperativa!==false&&!w.archivado&&!['baja','cancelado','cancelada'].includes(C.norm(w.estado))).map(w=>{let id='';try{id=sheetId(w);}catch{}return {id:w.id,ot:w.ot||w.nroCotizacion||'',cliente:w.cliente||'',descripcion:w.desc||w.descripcion||'',estado:w.estado||'',sheetUrl:id?'https://docs.google.com/spreadsheets/d/'+id+'/edit':'',materialesVersion:w.materialesProduccionSheet?.version||0};}).sort((a,b)=>Number(b.ot)-Number(a.ot))};}
async function ensure(db,body,email,deps={}){
 if(!C.READERS.includes(email))throw C.fail('Tu cuenta no tiene acceso a esta hoja.',403);
 if(Object.keys(body).some(k=>['ventas','produccion','panol','rows','filas','asignaciones','editors','sheetId','spreadsheetId'].includes(k)))throw C.fail('Este servicio sólo sincroniza el presupuesto original; no acepta datos de otro sector.',403);
 const workRef=db.collection('obras').doc(ident(body.obraId)),snap=await workRef.get();if(!snap.exists)throw C.fail('La obra ya no está disponible.',404);const w={...snap.data(),id:snap.id},quotes=deps.quotes||await V.quoteRows(db);if(!V.visible(w,quotes))throw C.fail('La cotización está en borrador o no está aprobada.',409);
 const id=sheetId(w),quote=V.quoteFor(w,quotes)||{},rows=C.salesRows(quote,w),signature=C.hash(rows),api=deps.api||await access(id,body,email),sheets=api.sheets;
 const meta=(await sheets.spreadsheets.get({spreadsheetId:id,fields:'spreadsheetId,properties(title,locale),sheets(properties,developerMetadata,protectedRanges)'})).data;
 const match=C.text(meta.properties?.title).match(/\bOT\s*0*(\d+)/i);if(!match||Number(match[1])!==Number(C.text(w.ot).match(/\d+/)?.[0]))throw C.fail('El archivo vinculado no corresponde al número de OT. No se modificó.');
 let tab=meta.sheets?.find(s=>s.properties.title===C.TITLE),metadata=tab?.developerMetadata?.find(d=>d.metadataKey===C.KEY),previous;
 if(tab&&!metadata)throw C.fail('Ya existe una solapa MATERIALES OT de otro formato. No se sobrescribió.');
 if(metadata){try{previous=JSON.parse(metadata.metadataValue);}catch{throw C.fail('La identificación de la solapa no es válida.');}if(previous.obraId!==w.id)throw C.fail('Esta solapa está vinculada a otra obra.');}
 if(!deps.skipEditors)await ensureEditors(api.drive,id);
 const record={version:2,obraId:w.id,presupuestoId:quote.id||w.presupuestoId||'',salesHash:signature},requests=[],created=!tab;
 if(!tab){const used=new Set((meta.sheets||[]).map(s=>s.properties.sheetId)),sid=deps.newSheetId??randomInt(1,2000000000);if(used.has(sid))throw C.fail('Reintentá crear la solapa.');tab={properties:{sheetId:sid,title:C.TITLE}};requests.push({addSheet:{properties:{sheetId:sid,title:C.TITLE,index:1,gridProperties:{rowCount:C.LAST,columnCount:26,frozenRowCount:4,hideGridlines:true}}}},...C.initialize(sid,w,rows,record,meta.properties?.locale));}
 else{if((previous.version||1)<2){if(!C.SALES.includes(email))throw C.fail('Ventas debe actualizar esta hoja para incorporar el precio unitario.',409);if(!tab.developerMetadata?.some(m=>m.metadataKey===C.UNIT_KEY))requests.push(...C.migrate(tab.properties.sheetId));}if((previous.salesHash!==signature||(previous.version||1)<2)&&C.SALES.includes(email))requests.push(...C.updateSales(tab.properties.sheetId,rows,record));requests.push(...C.protections(tab.properties.sheetId,tab.protectedRanges||[]));}
 if(!created)requests.push(C.comparison(tab.properties.sheetId,meta.properties?.locale));
 // Se corrige el formato de costos incluso cuando el presupuesto no cambió.
 if(tab&&!created)requests.push({repeatCell:{range:C.range(tab.properties.sheetId,4,C.LAST,4,6),cell:{userEnteredFormat:{numberFormat:{type:'NUMBER',pattern:'#,##0.00'}}},fields:'userEnteredFormat.numberFormat'}});
 const ficha=meta.sheets?.find(s=>s.properties.title==='FICHA');
 if(ficha){const end=Math.min(ficha.properties.gridProperties?.rowCount||1000,1000),content=(await sheets.spreadsheets.get({spreadsheetId:id,ranges:["'FICHA'!A1:F"+end],includeGridData:true,fields:'sheets(properties,data(startRow,rowData(values(formattedValue,userEnteredValue,note))))'})).data;const live=content.sheets?.find(s=>s.properties.title==='FICHA');if(live)requests.push(...require('./otLogisticaCoreV1').requests(live,w,quote));}
 if(requests.length)await sheets.spreadsheets.batchUpdate({spreadsheetId:id,requestBody:{requests}});
 const pending=!created&&previous.salesHash!==signature&&!C.SALES.includes(email),url='https://docs.google.com/spreadsheets/d/'+id+'/edit#gid='+tab.properties.sheetId;
 if(!deps.skipWorkCache)await workRef.set({materialesProduccionSheet:{version:1,spreadsheetId:id,sheetId:tab.properties.sheetId,url,verificadaEn:new Date().toISOString(),ventasPendientes:pending}},{merge:true});
 return {ok:true,url,creada:created,ventasPendientes:pending,sector:C.sector(email),mensaje:pending?'Ventas debe actualizar los materiales del presupuesto. Se conservaron las cargas de Producción y Pañol.':rows.length?'Ventas, Producción y Pañol tienen sus bloques protegidos.':'Ventas todavía no cargó insumos en el presupuesto. Producción y Pañol pueden completar sus bloques.'};
}
async function handle(req,res){const origin=req.get('origin');if(ORIGINS.has(origin)){res.set('Access-Control-Allow-Origin',origin);res.set('Vary','Origin');}res.set('Access-Control-Allow-Headers','Authorization, Content-Type');res.set('Access-Control-Allow-Methods','POST, OPTIONS');res.set('Cache-Control','no-store');if(req.method==='OPTIONS')return res.status(204).send('');if(req.method!=='POST')return res.status(405).json({ok:false,error:'Usá POST.'});try{const auth=C.text(req.get('authorization'));if(!auth.startsWith('Bearer '))throw C.fail('Iniciá sesión en TIZ.',401);const admin=require('firebase-admin'),token=await admin.auth().verifyIdToken(auth.slice(7)),email=C.norm(token.email);if(!C.READERS.includes(email))throw C.fail('Tu cuenta no tiene acceso a materiales por sector.',403);const db=admin.firestore();if(req.body?.mode==='production-materials-list')return res.json(await list(db));if(req.body?.mode==='production-materials-ensure')return res.json(await ensure(db,req.body,email));throw C.fail('Operación inválida.',400);}catch(err){return res.status(err.status||502).json({ok:false,error:err.message||'No se pudo preparar la solapa de materiales.'});}}
module.exports={handle,ensure,list,sheetId,ensureEditors,access,updateExistingCostAccess};
