'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {requestsFor,saveStatusDate:save,flush,handleStatusDate:handle}=require('../functions/obrasSeguimientoApiV2');
const Stats=require('../estadisticaResultadosCoreV1');
const email='info@tizpublicidad.com',at='2026-11-30T13:00:00Z';
const headers=['Fecha','F de Prod','Sem','OT/CT','Descripcion de la obra','Arquitecto','Cliente','Neto','Bruto','Gastos','F Real de Prod','Dias Prod','F Col','Dias Col','Realizado','OC','OP','Fecha FC','Nro FC','Proyectada','Semana proyectada','Confirmada','Prod','Col','fecha entrega','Status'];
const row=(desc='Cartel',estado='Pendiente')=>Object.assign(Array(26).fill(''),{3:'004830',4:desc,6:'Cliente de prueba',25:estado});
const identity={ot:'4830',cliente:'Cliente de prueba',desc:'Cartel',members:[{desc:'Cartel'}]};
const value=c=>c.rows[0].values[0].userEnteredValue;

test('el destino usa fecha real y fórmula de semana, sin tocar fechas previstas ni pagos',()=>{
 const prod=requestsFor([headers,row()],{kind:'produccion',fecha:'2026-11-25',group:identity},12).requests.map(r=>r.updateCells);
 assert.deepEqual(prod.map(r=>r.start.columnIndex),[10,22]);
 assert.deepEqual(value(prod[0]),{numberValue:46351});
 assert.deepEqual(value(prod[1]),{formulaValue:'=IF(K3="";"";ISOWEEKNUM(K3))'});
 const delivery=requestsFor([headers,row()],{kind:'entrega',fecha:'2026-11-25',group:identity},12).requests.map(r=>r.updateCells);
 assert.deepEqual(delivery.map(r=>r.start.columnIndex),[24,23,25]);
 assert.deepEqual(value(delivery[1]),{formulaValue:'=IF(Y3="";"";ISOWEEKNUM(Y3))'});
 const paid=requestsFor([headers,row('Cartel','Cobrado')],{kind:'entrega',fecha:'2026-11-25',group:identity},12);
 assert.deepEqual(paid.requests.map(r=>r.updateCells.start.columnIndex),[24,23]);
});

test('dos conceptos con la misma OT exigen identificar la fila y las fórmulas existentes se conservan',()=>{
 const job={kind:'entrega',fecha:'2026-11-25',group:identity};
 assert.deepEqual(requestsFor([headers,row('Otro cartel'),row()],job,12).rows,[4]);
 assert.throws(()=>requestsFor([headers,row(),row()],job,12),/coincidencia única/);
 assert.throws(()=>requestsFor([headers,Object.assign(row(),{23:'=M3'})],job,12),/fórmula distinta/);
 assert.deepEqual(requestsFor([headers,Object.assign(row(),{23:'=IF(Y3="","",ISOWEEKNUM(Y3))'})],job,12).rows,[3]);
});

function fixture(){
 const work={ot:'4830',cliente:'Cliente de prueba',desc:'Cartel',estado:'Pendiente',fprod_c:'2026-11-26',fcol_r:'2026-11-27',neto:100};
 let reads=0;
 const snapshots=()=>({id:'obra',exists:true,data:()=>work});
 function update(ref,patch){for(const [path,value] of Object.entries(patch)){
  let target=work;const keys=path.split('.');for(const k of keys.slice(0,-1))target=target[k]??={};target[keys.at(-1)]=value;
 }}
 const db={collection:()=>({doc:id=>({id,collection:()=>({doc:()=>({})})})}),runTransaction:fn=>{reads++;return fn({getAll:async()=>[snapshots()],get:async()=>snapshots(),update,set(){}});}};
 return {work,db,get reads(){return reads;}};
}

test('sin fecha o con fecha futura no se escribe el estado; la fecha elegida computa en Estadística',async()=>{
 const f=fixture(),body={ids:['obra'],estado:'Entregado',anteriores:{obra:'Pendiente'}};
 await assert.rejects(()=>handle(f.db,{}, {},body,'sin-permiso@example.test'),{status:403});
 for(const fechaReal of [undefined,'2026-11-31','2026-12-01'])await assert.rejects(()=>save(f.db,{...body,fechaReal},email,at),{status:400});
 assert.equal(f.reads,0);
 await save(f.db,{...body,fechaReal:'2026-11-25'},email,at);
 assert.equal(f.work.fechaEntregaReal,'2026-11-25');
 assert.equal(f.work.fcol_r,'2026-11-27');
 assert.equal(Stats.build([{id:'obra',estado:f.work.estado,members:[f.work]}],[],2026,'2026-11-30').weekly.find(x=>x.key==='2026-W48').entregas.importe,100);
});

test('pasar de Pendiente a Cobrado requiere fecha real, suma una entrega y sincroniza sin marcar Entregado en la planilla',async()=>{
 const f=fixture(),body={ids:['obra'],estado:'Cobrado',anteriores:{obra:'Pendiente'}};
 await assert.rejects(()=>save(f.db,body,email,at),{status:400});
 assert.equal(f.work.estado,'Pendiente');
 await save(f.db,{...body,fechaReal:'2026-11-25'},email,at);
 assert.equal(f.work.estado,'Cobrado');
 assert.equal(f.work.fechaEntregaReal,'2026-11-25');
 assert.equal(f.work.estadoGestionV1.fechaReal,'2026-11-25');
 const stats=Stats.build([{id:'obra',estado:f.work.estado,members:[f.work]}],[],2026,'2026-11-30');
 assert.equal(stats.weekly.find(x=>x.key==='2026-W48').entregas.importe,100);
 const {requests}=requestsFor([headers,row()],f.work.fechasRealesPlanillaV1.entrega,12);
 assert.deepEqual(requests.map(r=>r.updateCells.start.columnIndex),[24,23]);
});

test('si falla Google Sheets, la fecha queda pendiente y el reintento la confirma una sola vez',async()=>{
 const f=fixture();let attempts=0;
 const sheets={spreadsheets:{values:{get:async()=>({data:{values:[headers,row()]}})},batchUpdate:async()=>{if(++attempts===1)throw Error('Temporal');}}};
 const config={spreadsheetId:'test',sheetId:12,sheet:'Base de datos'};
 await save(f.db,{ids:['obra'],estado:'Producida',anteriores:{obra:'Pendiente'},fechaReal:'2026-11-25'},email,at);
 assert.equal(f.work.fprod_r,'2026-11-25');
 assert.equal(f.work.fprod_c,'2026-11-26');
 await assert.rejects(()=>flush(f.db,sheets,config,'obra','produccion'),/Temporal/);
 assert.equal(f.work.fechasRealesPlanillaV1.produccion.pending,true);
 assert.deepEqual(await flush(f.db,sheets,config,'obra','produccion'),[3]);
 assert.deepEqual(await flush(f.db,sheets,config,'obra','produccion'),[]);
 assert.equal(attempts,2);
});
