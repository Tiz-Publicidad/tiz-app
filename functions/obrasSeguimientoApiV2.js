'use strict';
const C=require('./obrasSeguimientoCoreV2');
const fail=(message,status=400)=>Object.assign(Error(message),{status});
const valueAt=(o,path)=>path.split('.').reduce((v,k)=>v?.[k],o);
const changed=(work,patch)=>Object.entries(patch).some(([k,v])=>k!=='referenciaGoogle2026'&&JSON.stringify(valueAt(work,k)??'')!==JSON.stringify(v??''));
async function sync(db,user,at=new Date().toISOString()){
 if(!C.canSync(user))throw fail('Tu cuenta no puede actualizar la referencia de obras.',403);
 const {google}=require('googleapis'),auth=new google.auth.GoogleAuth({scopes:['https://www.googleapis.com/auth/spreadsheets.readonly']}),sheets=google.sheets({version:'v4',auth});
 const result=await sheets.spreadsheets.values.get({spreadsheetId:'1mOhuPKcMG8PO3QsY3g84WL4p3o43t4ilK8Jx1DHjF5M',range:"'Base de datos'!A2:AL",valueRenderOption:'FORMATTED_VALUE'});
 const source=C.references({rows:result.data.values||[],firstRow:2});if(!source.length)throw fail('La referencia no devolvió obras. No se realizaron cambios.');
 const [initial,clientsSnap]=await Promise.all([db.collection('obras').get(),db.collection('clientes').get()]);
 const ids=initial.docs.map(d=>d.id),clients=clientsSnap.docs.map(d=>({...d.data(),id:d.id}));let updated=0,plan;
 // Cada bloque revalida las obras actuales. Máximo 200 obras + sus auditorías por transacción.
 for(let start=0;start<ids.length;start+=200){const target=new Set(ids.slice(start,start+200));
  const count=await db.runTransaction(async tx=>{
   const snap=await tx.get(db.collection('obras')),works=snap.docs.map(d=>({...d.data(),id:d.id}));plan=C.referencePlan(works,source,clients,at);let count=0;
   for(const u of plan.updates.filter(u=>target.has(u.id))){const work=works.find(w=>w.id===u.id);
    if(work.estadoGestionV1?.fechaReal&&work.estadoGestionV1.estado===work.estado&&u.patch.estado==='Pendiente'){
     delete u.patch.estado;delete u.patch.cobr;
    }
    if(!changed(work,u.patch))continue;
    const ref=db.collection('obras').doc(u.id);tx.update(ref,u.patch);tx.set(ref.collection('seguimientoHistorial').doc(),{tipo:'referencia',fecha:at,usuario:user.email,estadoAnterior:C.T(work.estado),estadoNuevo:u.patch.estado||C.T(work.estado),filas:u.sourceRows});count++;
   }
   return count;
  });updated+=count;
 }
 const summary={ok:true,leidaEn:at,obrasVinculadas:plan?.linked||0,documentosActualizados:updated,sinVincular:plan?.unmatched||[],filasReferencia:source.length};
 await db.collection('integraciones').doc('obrasReferencia2026').set({...summary,actualizadoPor:user.email});return summary;
}
async function save(db,body,user,at=new Date().toISOString()){
 if(!C.canProduction(user))throw fail('Calidad o Producción deben completar este seguimiento.',403);
 const id=C.T(body.obraId);if(!/^[\w-]{1,150}$/.test(id))throw fail('Obra inválida.');
 return db.runTransaction(async tx=>{
  const snap=await tx.get(db.collection('obras')),works=snap.docs.map(d=>({...d.data(),id:d.id})),group=C.grouped(works).find(g=>g.ids.includes(id));
  if(!group)throw fail('La obra ya no está disponible.',404);
  const versions=body.versiones||{};if(Object.keys(versions).length!==group.ids.length||group.ids.some(id=>Number(versions[id])!==group.versions[id]))throw fail('Otra persona actualizó la obra. Cerrá el formulario y volvé a abrirlo.',409);
  const patches=group.members.map(o=>({id:o.id,patch:C.trackingPatch(o,body.campos||{},user,at,C.day(),group.id+":"+at)}));
  for(const p of patches){const ref=db.collection('obras').doc(p.id),old=works.find(w=>w.id===p.id);tx.update(ref,p.patch);tx.set(ref.collection('seguimientoHistorial').doc(),{tipo:'seguimiento',fecha:at,usuario:user.email,antes:old.obraSeguimientoV2||{},despues:p.patch.obraSeguimientoV2});}
  return {ok:true,obraId:group.id,patches};
 });
}
async function handle(db,body,user){if(body.mode==='quality-checklist-obras-sync')return sync(db,user);if(body.mode==='quality-checklist-obras-save')return save(db,body,user);throw fail('Operación de seguimiento inválida.');}

const randomUUID=()=>require('node:crypto').randomUUID();
const L=require('./baseMadreLayoutV1');
const dateFail=(message,status=409)=>Object.assign(Error(message),{status});
const validId=id=>typeof id==='string'&&/^[\w-]{1,150}$/.test(id);
const stateField=kind=>'fechasRealesPlanillaV1.'+kind;
const readJob=(work,kind)=>work?.fechasRealesPlanillaV1?.[kind];
const statusDateKind=estado=>estado==='Producida'?'produccion':['Entregado','Cobrado'].includes(estado)?'entrega':'';

function requestsFor(values,job,sheetId){
 const fields=L.layout(values[0]||[],{
  ot:['ot ct','ot'],desc:['descripcion de la obra','descripcion'],cliente:['cliente'],
  prodReal:['f real de prod','fecha real de produccion'],prodWeek:['prod'],
  entregaReal:['fecha entrega','fecha de entrega'],entregaWeek:['col'],status:['status','estado']
 });
 const source=values.slice(1).flatMap((r,i)=>C.T(r[fields.ot])?[{row:i+3,ot:C.T(r[fields.ot]),desc:C.T(r[fields.desc]),cliente:C.T(r[fields.cliente]),cells:r}]:[]);
 const {rows:matches}=C.linkReference([job.group],source)[0];
 const descriptions=new Set(job.group.members.map(m=>C.norm(m.desc)).filter(Boolean));
 const exact=matches.filter(r=>descriptions.has(C.norm(r.desc)));
 const targets=matches.length===1?matches:exact.length===descriptions.size&&new Set(exact.map(r=>C.norm(r.desc))).size===exact.length?exact:[];
 if(!targets.length)throw dateFail('No hay una coincidencia única para esta OT y cliente en TIZ 2026. Revisá las filas de la planilla y reintentá.');
 const prod=job.kind==='produccion',dateColumn=prod?fields.prodReal:fields.entregaReal,weekColumn=prod?fields.prodWeek:fields.entregaWeek;
 const serial=Date.parse(job.fecha+'T00:00:00Z')/86400000+25569;
 const requests=[];
 for(const {row,cells} of targets){
  const dateRef=L.column(dateColumn)+row;
  const weekFormula=`=IF(${dateRef}="";"";ISOWEEKNUM(${dateRef}))`;
  const formulaAt=col=>C.T(cells[col]).startsWith('=');
  if(formulaAt(dateColumn)||(formulaAt(weekColumn)&&C.T(cells[weekColumn]).replace(/,/g,';')!==weekFormula))throw dateFail('La fecha o semana de destino tiene una fórmula distinta. Revisá la fila de TIZ 2026 y reintentá.');
  const write=(column,cell,fields)=>({updateCells:{start:{sheetId,rowIndex:row-1,columnIndex:column},rows:[{values:[cell]}],fields}});
  requests.push(write(dateColumn,{userEnteredValue:{numberValue:serial},userEnteredFormat:{numberFormat:{type:'DATE',pattern:'dd/mm/yyyy'}},dataValidation:{condition:{type:'DATE_IS_VALID'},strict:true}},'userEnteredValue,userEnteredFormat.numberFormat,dataValidation'));
  requests.push(write(weekColumn,{userEnteredValue:{formulaValue:weekFormula},userEnteredFormat:{numberFormat:{type:'NUMBER',pattern:'0'}}},'userEnteredValue,userEnteredFormat.numberFormat'));
  if(!prod&&job.estado!=='Cobrado'&&['','Pendiente','Entregado'].includes(C.T(cells[fields.status]))){
   requests.push(write(fields.status,{userEnteredValue:{stringValue:'Entregado'}},'userEnteredValue'));
  }
 }
 return {requests,rows:targets.map(r=>r.row)};
}

async function saveStatusDate(db,body,email,at=new Date().toISOString()){
 const {ids,estado,anteriores}=body,kind=statusDateKind(estado);
 if(!kind||!Array.isArray(ids)||!ids.length||ids.length>100||new Set(ids).size!==ids.length||ids.some(id=>!validId(id)))throw dateFail('La selección o el estado de Obras no es válido.',400);
 const fecha=C.iso(body.fechaReal);
 if(!fecha||fecha!==body.fechaReal||fecha>C.day(new Date(at)))throw dateFail('Ingresá una fecha real válida, hasta hoy.',400);
 const jobId=randomUUID();
 return db.runTransaction(async tx=>{
  const refs=ids.map(id=>db.collection('obras').doc(id)),docs=await tx.getAll(...refs);
  if(docs.some(d=>!d.exists))throw dateFail('La obra cambió. Actualizá el listado.');
  const works=docs.map(d=>({...d.data(),id:d.id})),groups=C.grouped(works),g=groups[0];
  if(groups.length!==1||g.ids.length!==ids.length||works.some(w=>w.estado!==anteriores?.[w.id]))throw dateFail('Otra persona actualizó la obra. Actualizá el listado.');
  const owner=works.find(w=>w.id===g.id);
  if(Number(readJob(owner,kind)?.lockUntil)>Date.now())throw dateFail('La fecha anterior se está guardando en TIZ 2026. Reintentá en unos segundos.');
  const job={id:jobId,kind,estado,fecha,pending:true,group:{id:g.id,ot:g.ot,desc:g.desc,cliente:g.cliente,members:g.members.map(w=>({desc:C.T(w.desc||w.descripcion),clienteId:C.T(w.clienteId)}))}};
  const patches=works.map((w,i)=>{
   const patch=C.statusPatch(w,estado,{email},at);
   patch.estadoGestionV1.fechaReal=fecha;
   if(kind==='produccion')Object.assign(patch,{
    fprod_r:fecha,'obraSeguimientoV2.produccionReal':fecha,
    'obraSeguimientoV2.version':(Number(w.obraSeguimientoV2?.version)||0)+1,
    'gestionSectores.produccion.real':fecha,'estadisticaResultadosV1.produccion':{fecha,registradoEn:at,usuario:email}
   });
   else Object.assign(patch,{fechaEntregaReal:fecha,'estadisticaResultadosV1.entrega':{fecha,activa:true,registradoEn:at,usuario:email}});
   if(w.id===g.id)patch[stateField(kind)]=job;
   tx.update(refs[i],patch);
   tx.set(refs[i].collection('seguimientoHistorial').doc(),{tipo:'estado',fecha:at,fechaReal:fecha,usuario:email,estadoAnterior:C.T(w.estado),estadoNuevo:estado});
   return {id:w.id,patch};
  });
  return {id:g.id,kind,patches};
 });
}

async function flush(db,sheets,{spreadsheetId,sheetId,sheet},id,kind){
 if(!validId(id)||!['produccion','entrega'].includes(kind))throw dateFail('Fecha pendiente inválida.',400);
 const ref=db.collection('obras').doc(id),field=stateField(kind),lease=randomUUID();
 const job=await db.runTransaction(async tx=>{
  const w=(await tx.get(ref)).data(),job=readJob(w,kind);
  if(!job?.pending)return null;
  if(!C.active(w)||C.isBaja(w))throw dateFail('La obra ya no está activa.');
  if(Number(job.lockUntil)>Date.now())throw dateFail('La fecha ya se está guardando. Reintentá en unos segundos.');
  tx.update(ref,{[field]:{...job,lease,lockUntil:Date.now()+90000}});
  return job;
 });
 if(!job)return [];
 let rows;
 try{
  const result=await sheets.spreadsheets.values.get({spreadsheetId,range:`'${sheet}'!A2:AL`,valueRenderOption:'FORMULA'});
  const planned=requestsFor(result.data.values||[],job,sheetId);
  await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:planned.requests}});
  rows=planned.rows;
 } finally {
  await db.runTransaction(async tx=>{
   if(readJob((await tx.get(ref)).data(),kind)?.lease!==lease)return;
   tx.update(ref,{[field]:rows?{id:job.id,kind,fecha:job.fecha,pending:false,rows}:job});
  });
 }
 return rows;
}

async function handleStatusDate(db,sheets,config,body,email){
 if(!C.canStatus({email}))throw dateFail('Tu cuenta no puede modificar el estado de Obras.',403);
 if(body.mode==='obras-fecha-reintentar')return {ok:true,rows:await flush(db,sheets,config,body.id,body.kind)};
 const saved=await saveStatusDate(db,body,email);
 try{
  const rows=await flush(db,sheets,config,saved.id,saved.kind);
  const owner=saved.patches.find(p=>p.id===saved.id),field=stateField(saved.kind),job=owner.patch[field];
  owner.patch[field]={id:job.id,kind:job.kind,fecha:job.fecha,pending:false,rows};
  return {ok:true,...saved,rows};
 }catch(e){
  return {ok:true,...saved,syncError:e.status===409?e.message:'No se pudo guardar la fecha en TIZ 2026. Podés reintentar desde Obras.'};
 }
}

module.exports={handle,sync,save,handleStatusDate,requestsFor,saveStatusDate,flush};
