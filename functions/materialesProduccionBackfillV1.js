'use strict';
// One-time preparation of existing active production files. No operational entries are rewritten.
const A=require('./materialesProduccionApiV1'),C=require('./materialesProduccionCoreV1'),V=require('./vigenciaComercialCoreV1');
async function run(db){const list=await A.list(db),quotes=await V.quoteRows(db),works=list.obras.filter(w=>w.sheetUrl&&['aprobado','pendiente','cobrado pendiente','en produccion','en proceso'].includes(C.norm(w.estado)));if(works.length>80)throw Error('Hay más de 80 hojas activas. Revisar el alcance antes de continuar.');let done=0;const pending=[];for(const w of works){try{const result=await A.ensure(db,{obraId:w.id},C.SALES[0],{quotes,skipWorkCache:true});done++;console.log('OK OT '+w.ot);}catch(err){pending.push(w.ot);console.log('PENDIENTE OT '+w.ot+': '+String(err.message).replace(/[\w-]{20,}/g,'[identificador]'));}}console.log(JSON.stringify({preparadas:done,pendientes:pending}));return {done,pending};}
async function updateCostAccess(db){
 const {obras}=await A.list(db);
 const active=new Set(['aprobado','pendiente','cobrado pendiente','producida','en produccion','en proceso','entregado']);
 const works=obras.filter(work=>work.sheetUrl&&active.has(C.norm(work.estado)));
 let updated=0,withoutTab=0;
 const pending=[];
 for(const work of works){
  try{
   if(await A.updateExistingCostAccess(work)){updated++;console.log('Permiso de costos actualizado OT '+work.ot);}
   else withoutTab++;
  }catch(err){
   pending.push(work.ot);
   console.log('Permiso pendiente OT '+work.ot+': '+String(err.message).replace(/[\w-]{20,}/g,'[identificador]'));
  }
 }
 console.log(JSON.stringify({actualizadas:updated,sinSolapa:withoutTab,pendientes:pending}));
 return {updated,withoutTab,pending};
}
if(require.main===module){const admin=require('firebase-admin');if(!admin.apps.length)admin.initializeApp({projectId:'tiz---app'});const action=process.argv.includes('--actualizar-permisos-costos')?updateCostAccess:run;action(admin.firestore()).catch(err=>{console.error(err.message);process.exitCode=1;});}
module.exports={run,updateCostAccess};
