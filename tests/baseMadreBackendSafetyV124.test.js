const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../functions/baseMadreBackendV120.js'),'utf8');
function setup({credit=false,duplicate=false,wrongOt=false,formula=false}={}){
 const writes=[],row=Array(26).fill('');row[2]='4708';row[5]='Cliente';row[17]='07/09/26';row[18]='1472.0';row[24]='29/09/26';row[25]='Pendiente';
 const o={ot:wrongOt?'4709':'4708',cliente:'Cliente',comprobantesArca:[{numeroCompleto:'00009-00001472',cbteTipo:credit?3:1,familia:credit?'credito':'factura',fecha:'2026-09-07',total:121,neto:100,fechaVencimientoPago:'2026-10-07'}],cobranzaEstadoManual:'cobrado'};
 const db={collection:()=>({doc:()=>({get:async()=>({exists:true,id:'o',data:()=>o}),set:async()=>{}})})};
 const sheets={spreadsheets:{values:{get:async args=>({data:{values:args.range.endsWith('A2:AL2')?[Object.assign(['Fecha','Sem','OT/CT','Descripcion de la obra','Arquitecto','Cliente','Neto','Bruto'],{24:'fecha entrega',25:'Status'})]:args.range.endsWith('C3:C')?(duplicate?[['4708'],['4708']]:[['4708']]):args.valueRenderOption==='FORMULA'?[[...Array(20).fill(''),formula?'=WEEKNUM(T3;2)':'']]:[row]}}),batchUpdate:async args=>writes.push(args)}}};
 const exports={};vm.runInNewContext(source+'\nexports.testSync=syncBilling;', {exports,console,require:n=>n==='./baseMadreLayoutV1'?require('../functions/baseMadreLayoutV1'):n==='firebase-admin'?{}:n==='googleapis'?{google:{}}:{onRequest:(_,h)=>h}});
 return{writes,run:()=>exports.testSync({db,sheets,requestedOt:'4708',obraId:'o',email:'info@tizpublicidad.com'})};
}
test('no exporta una nota de crédito a la celda de factura',async()=>{const {writes,run}=setup({credit:true});await assert.rejects(run,/nota de crédito/);assert.equal(writes.length,0)});
test('rechaza obraId de otra OT',async()=>{const {writes,run}=setup({wrongOt:true});await assert.rejects(run,/no corresponde/);assert.equal(writes.length,0)});
test('no escribe en la primera fila de una OT con anticipo y saldo',async()=>{const {writes,run}=setup({duplicate:true});await assert.rejects(run,/varias filas/);assert.equal(writes.length,0)});
test('conserva el FC existente y la fórmula de semana; actualiza el cobro y fecha faltante',async()=>{const {writes,run}=setup({formula:true});const result=await run();assert.equal(result.updated,true);const changes=writes[0].requestBody.data;assert.equal(changes.some(c=>c.range.includes('!S3')||c.range.includes('!U3')||c.range.includes('!Y3')),false);assert.equal(changes.find(c=>c.range.includes('!Z3')).values[0][0],'Cobrado');assert.equal(changes.find(c=>c.range.includes('!T3')).values[0][0],'07/10/2026')});

function approvalSetup({wrongOt=false, wrongAmount=false, changed=false, concurrent=null}={}) {
  const headers=['Fecha','F de Prod','Sem','OT/CT','Descripcion de la obra','Arquitecto','Cliente','Neto','Bruto',...Array(16).fill(''),'Status'];
  const row=['01/12/26','',49,'4779','Anterior','','Cliente',100,121,...Array(16).fill(''),'Entregado'];
  const approved={nro:wrongOt?'4780':'4779',revision:'1.1',estado:'Aprobado',fecha:'01/12/26',cliente:'Cliente',desc:'Actual',items:[{precio:12.345,cant:3}],baseMadrePrecioPendiente:'solicitud'};
  const changes=[], marks=[];
  const doc={id:'revision-editada',data:()=>approved,exists:true};
  const db={
    collection:name=>{
      assert.equal(name,'presupuestos');
      return {doc:id=>{assert.equal(id,doc.id);return {get:async()=>doc};},limit:()=>assert.fail('La aprobación debe leer el documento solicitado')};
    },
    runTransaction:async fn=>fn({get:async()=>changed||concurrent?{data:()=>({...approved,...(changed?{baseMadrePrecioPendiente:'posterior'}:concurrent)})}:doc,set:(_ref,mark)=>marks.push(mark)}),
  };
  const sheets={spreadsheets:{values:{
    get:async ({range,valueRenderOption})=>({data:{values:range.endsWith('A2:AL2')?[headers]:range.endsWith('D3:D')?[['4779']]:[valueRenderOption==='UNFORMATTED_VALUE'&&wrongAmount?Object.assign([...row],{7:100}):row]}}),
    batchUpdate:async ({requestBody:{data}})=>{
      for(const {range,values:[cells]} of data){
        changes.push(range);
        const start=range.split('!')[1].charCodeAt(0)-65;
        cells.forEach((value,i)=>{row[start+i]=value;});
      }
    },
  }}};
  const exports={};
  vm.runInNewContext(source,{exports,console:{error(){}},require:name=>{
    if(name==='firebase-admin')return {firestore:()=>db,auth:()=>({verifyIdToken:async()=>({email:'test@tizpublicidad.com'})})};
    if(name==='googleapis')return {google:{auth:{GoogleAuth:class{}},sheets:()=>sheets}};
    if(name==='./baseMadreLayoutV1')return require('../functions/baseMadreLayoutV1');
    return {onRequest:(_,handler)=>handler};
  }});
  const res={code:200,set(){},status(n){this.code=n;return this;},json(data){this.body=data;return this;}};
  return {changes,marks,row,run:()=>exports.sincronizarBaseMadreV120({method:'POST',get:()=> 'Bearer test',body:{ot:'4779',presupuestoId:doc.id}},res)};
}
test('actualiza el neto y el bruto de la revisión aprobada en su fila existente',async()=>{
  const {run,row,marks}=approvalSetup();
  const {code,body}=await run();
  assert.equal(code,200);
  assert.equal(body.updated,true);
  assert.equal(body.row,3);
  assert.equal(row[7],37.04);
  assert.equal(row[8],44.82);
  assert.equal(row[25],'Entregado');
  assert.equal(marks[0].baseMadrePrecioPendiente,null);
});
test('no sincroniza un presupuesto que pertenece a otra OT',async()=>{
  const {run,changes}=approvalSetup({wrongOt:true});
  assert.equal((await run()).code,409);
  assert.equal(changes.length,0);
});
test('no marca el presupuesto como sincronizado si el precio leído difiere',async()=>{
  const {run,marks}=approvalSetup({wrongAmount:true});
  assert.match((await run()).body.error,/neto o bruto/);
  assert.equal(marks.length,0);
});
test('conserva el reintento si se guardó otro precio durante la sincronización',async()=>{
  const {run,marks}=approvalSetup({changed:true});
  assert.equal((await run()).code,409);
  assert.equal(marks.length,0);
});
test('vuelve a encolar si una edición de la descripción se confirmó antes que una escritura anterior',async()=>{
  const {run,marks}=approvalSetup({concurrent:{desc:'Versión más reciente',baseMadrePrecioPendiente:null}});
  assert.equal((await run()).code,409);
  assert.equal(marks.length,1);
  assert.match(marks[0].baseMadrePrecioPendiente,/^\d{4}-\d{2}-\d{2}T/);
});
