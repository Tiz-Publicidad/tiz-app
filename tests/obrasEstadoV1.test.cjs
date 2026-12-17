'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const C=require('../functions/obrasSeguimientoCoreV2'),html=fs.readFileSync(require.resolve('../index.html'),'utf8'),ui=fs.readFileSync(require.resolve('../obrasSeguimientoV2'),'utf8');
const user={email:'info@tizpublicidad.com'},work=(id='a',extra={})=>({id,ot:'4800',cliente:'Cliente',desc:'Cartel',estado:'Pendiente',cobros:[{importe:50}],neto:100,fcol_r:'2026-11-01',...extra});
function transactionFixture(initial,actor=user,failCommit=false){
 const rows=new Map(initial.map(w=>[w.id,structuredClone(w)])),writes=[],audits=[],window={currentUser:actor,TIZObrasSeguimientoCoreV2:C};
 const runTransaction=async(_,fn)=>{const pending=[],events=[];let writing=false;const r=await fn({get:async ref=>{assert.equal(writing,false);return{exists:()=>rows.has(ref.id),data:()=>structuredClone(rows.get(ref.id))};},update:(ref,patch)=>{writing=true;pending.push({id:ref.id,patch});},set:(ref,event)=>{writing=true;events.push({ref,event});}});if(failCommit)throw Error('Sin conexión');for(const p of pending){Object.assign(rows.get(p.id),p.patch);writes.push(p);}audits.push(...events);return r;};
 vm.runInNewContext(html.slice(html.indexOf('window.cambiarEstadoObraV1 ='),html.indexOf('// Compatibilidad: la baja directa')),{window,db:{},doc:(...args)=>args.length===3?{id:args[2]}:{parent:args[0],id:'audit'},collection:(ref,name)=>({ref,name}),runTransaction,Date,Set,Promise});
 return{window,rows,writes,audits,save:(ids,state,old=Object.fromEntries(initial.map(w=>[w.id,w.estado])))=>window.cambiarEstadoObraV1(ids,state,old)};
}
test('la cuenta administrativa edita y los usuarios sin permiso conservan consulta',()=>{
 assert.equal(C.canStatus(user),true);
 for(const email of ['diseno@example.test','calidad@example.test','colocaciones@example.test'])assert.equal(C.canStatus({email,isAdmin:true}),false);
 assert.equal(C.canStatus(null),false);
});
test('actualiza todas las filas de una OT y audita sin alterar cobros, importes ni fechas',async()=>{
 for(const state of C.EDITABLE_STATES){const a=work(),b=work('b',{desc:'Saldo'}),other=work('c',{ot:'4801'}),f=transactionFixture([a,b,other]);await f.save(['a','b'],state);assert.equal(f.writes.length,2);assert.equal(f.audits.length,2);for(const id of ['a','b']){const w=f.rows.get(id);assert.equal(w.estado,state);assert.equal(w.cobr,state);assert.deepEqual(w.cobros,a.cobros);assert.equal(w.neto,100);assert.equal(w.fcol_r,a.fcol_r);assert.equal(w.estadoGestionV1.usuario,user.email);}assert.equal(f.rows.get('c').estado,'Pendiente');assert.equal(f.audits[0].event.estadoNuevo,state);}
});
test('rechaza estados ajenos, bajas, archivados, revisiones antiguas y cuentas sin permiso sin escritura parcial',async()=>{
 for(const [works,actor,state] of [[[work()],{},'Cobrado'],[[work()],user,'Baja'],[[work()],user,'Aprobado'],[[work('a',{estado:'Baja'})],user,'Pendiente'],[[work('a',{archivado:true})],user,'Cobrado'],[[work('a',{revisionVigente:false})],user,'Cobrado'],[[work(),work('b',{bajaObra:{activa:true}})],user,'Cobrado']]){const f=transactionFixture(works,actor);await assert.rejects(f.save(works.map(w=>w.id),state));assert.equal(f.writes.length,0);assert.equal(f.audits.length,0);}
});
test('conflicto, documento faltante, OT o cliente distinto y fallo de conexión no producen cambios parciales',async()=>{
 const cases=[{works:[work()],ids:['a'],old:{a:'Entregado'}},{works:[work()],ids:['a','missing']},{works:[work(),work('b',{ot:'4801'})],ids:['a','b']},{works:[work(),work('b',{cliente:'Otro'})],ids:['a','b']},{works:[work()],ids:['a'],fail:true}];
 for(const c of cases){const f=transactionFixture(c.works,user,c.fail);await assert.rejects(f.save(c.ids,'Cobrado',c.old));assert.equal(f.writes.length,0);assert.equal(f.audits.length,0);assert.equal(f.rows.get('a').estado,'Pendiente');}
});
test('valida IDs vacíos, duplicados, rutas y selecciones excesivas',async()=>{
 const f=transactionFixture([work()]);for(const ids of [[],['a','a'],['a/b'],[''],Array(101).fill('a')])await assert.rejects(f.save(ids,'Cobrado'));assert.equal(f.writes.length,0);
});
function uiFixture(actor=user){
 const picker={value:C.day(new Date(Date.now()-86400000)),action:'guardar'};
 const document={body:{appendChild(){}},createElement(){let close;return {setAttribute(){},addEventListener(event,fn){close=fn;},showModal(){this.returnValue=picker.action;close();},querySelector(){return {value:picker.value};},remove(){}};}};
 const a=work(),window={currentUser:actor,DB:{obras:[a]},showToast(){}},consulta={generation:0,busy:true,works:[structuredClone(a)]},S={error:'',message:'',qualityKey:'old',states:new Set()},ctx={C,window,document,consulta,S,Set,Object,user:()=>window.currentUser,groups:()=>C.grouped(consulta.works),E:v=>String(v).replaceAll('"','&quot;'),badge:s=>'<span>'+s+'</span>',render(){},renderQuality(){}};
 vm.runInNewContext(ui.slice(ui.indexOf('const statusSaving='),ui.indexOf('const oldEditButton='))+'\nglobalThis.cell=statusCell;globalThis.save=saveStatus;',ctx);
 return{...ctx,ctx,picker,select:state=>({dataset:{o2Status:'a'},value:state,setAttribute(){}})};
}
test('la columna muestra un desplegable accesible sólo a los habilitados y conserva Baja como etiqueta',()=>{
 const f=uiFixture();assert.match(f.ctx.cell(C.grouped([work()])[0]),/<select.*aria-label="Estado de CT\/OT 4800"/);assert.match(f.ctx.cell(C.grouped([work()])[0]),/value="Pendiente" selected/);assert.doesNotMatch(f.ctx.cell(C.grouped([work('a',{estado:'Baja'})])[0]),/<select/);f.window.currentUser={email:'diseno@example.test'};assert.doesNotMatch(f.ctx.cell(C.grouped([work()])[0]),/<select/);
});
test('guardado confirma en la consulta y base local, invalida una lectura anterior y bloquea doble envío',async()=>{
 const f=uiFixture();let done,calls=0;f.window.obrasFechaEstadoApiV1=body=>{calls++;assert.equal(body.fechaReal,f.picker.value);return new Promise(r=>done=r);};const select=f.select('Entregado'),saving=f.ctx.save(select);assert.equal(select.disabled,true);await f.ctx.save(f.select('Cobrado'));assert.equal(calls,1);done({patches:[{id:'a',patch:{estado:'Entregado',cobr:'Entregado'}}]});await saving;assert.equal(f.consulta.works[0].estado,'Entregado');assert.equal(f.window.DB.obras[0].estado,'Entregado');assert.equal(f.consulta.generation,1);assert.equal(f.consulta.busy,false);assert.match(f.S.message,/Entregado/);
});
test('cancelar la fecha real no cambia el estado ni llama al servidor',async()=>{
 const f=uiFixture();f.picker.action='cancelar';let calls=0;
 f.window.obrasFechaEstadoApiV1=async()=>{calls++;};
 for(const estado of ['Producida','Cobrado']){
  const select=f.select(estado);
  await f.ctx.save(select);
  assert.equal(select.value,'Pendiente');
 }
 assert.equal(calls,0);assert.equal(f.window.DB.obras[0].estado,'Pendiente');
});
test('al elegir Cobrado se abre la fecha de entrega y se envían juntos el estado y la fecha',async()=>{
 const f=uiFixture();
 f.window.obrasFechaEstadoApiV1=async body=>{
  assert.equal(body.estado,'Cobrado');
  assert.equal(body.fechaReal,f.picker.value);
  return {patches:[{id:'a',patch:{estado:'Cobrado',fechaEntregaReal:body.fechaReal}}]};
 };
 await f.ctx.save(f.select('Cobrado'));
 assert.equal(f.window.DB.obras[0].estado,'Cobrado');
 assert.equal(f.window.DB.obras[0].fechaEntregaReal,f.picker.value);
});
test('fallo conserva estado anterior y muestra error; una respuesta de otra sesión no modifica la nueva',async()=>{
 const f=uiFixture();f.window.cambiarEstadoObraV1=async()=>{throw Error('Sin conexión');};await f.ctx.save(f.select('Cobrado pendiente'));assert.equal(f.consulta.works[0].estado,'Pendiente');assert.equal(f.window.DB.obras[0].estado,'Pendiente');assert.equal(f.S.error,'Sin conexión');let done;f.window.cambiarEstadoObraV1=()=>new Promise(r=>done=r);const saving=f.ctx.save(f.select('Cobrado pendiente'));f.window.currentUser={email:'otro'};done([{id:'a',patch:{estado:'Cobrado pendiente'}}]);await saving;assert.equal(f.consulta.works[0].estado,'Pendiente');
});

test('un refresh conserva el selector enfocado y pospone cambios de filas hasta terminar la interacción',()=>{
 const select={dataset:{o2Status:'a'},matches:()=>true},body={__rowsHTML:undefined,contains:n=>n===select,querySelectorAll:()=>[select]},feedback={},count={};let html='',writes=0;
 Object.defineProperty(body,'innerHTML',{get:()=>html,set:value=>{html=value;writes++;}});
 const w=work('a',{ot:'4780'}),g=C.grouped([w])[0],doc={activeElement:null,getElementById:id=>({'obras2-body':body,'obras2-feedback':feedback,'obras2-count':count}[id]),querySelector:()=>null};
 const ctx={document:doc,groups:()=>[g],C,S:{query:'',states:new Set(['Pendiente']),unmatched:[],error:'',message:''},statusSaving:new Set(),statusRenderPending:false,E:String,date:String,productionDate:()=>'',placementDate:()=>'',deliveryCell:()=>'',plannedDays:()=>'',statusCell:()=>'<select>Pendiente</select>',pendingDateButtons:()=>'',editButton:()=>'',usesConsulta:()=>false,window:{},consulta:{}};
 vm.runInNewContext(ui.slice(ui.indexOf('function renderRows(){'),ui.indexOf('\nfunction render(){'))+'\nglobalThis.paint=renderRows;',ctx);
 ctx.paint();assert.equal(writes,1);ctx.paint();assert.equal(writes,1,'No recrear controles por un refresh sin cambios');
 doc.activeElement=select;g.desc='Texto actualizado en segundo plano';ctx.paint();assert.equal(writes,1);assert.equal(ctx.statusRenderPending,true);assert.equal(select.__expectedStates.a,'Pendiente');
 doc.activeElement=null;ctx.paint();assert.equal(writes,2);assert.equal(ctx.statusRenderPending,false);
 ctx.statusSaving.add('a');g.desc='Otro cambio durante el guardado';ctx.paint();assert.equal(writes,2);ctx.statusSaving.clear();ctx.paint();assert.equal(writes,3);
});

test('la entrega congela los días corridos desde el alta, incluso después de cobrar',()=>{
 const initial=work('a',{fechaAltaObra:'2026-11-19',fcol_c:'2026-11-20'});
 const elapsed=(record,today)=>C.deliveryElapsed(C.grouped([record])[0],today);
 assert.deepEqual(elapsed(initial,'2026-11-19'),{days:0,end:''});
 assert.deepEqual(elapsed({...initial,estado:'Producida'},'2026-11-23'),{days:4,end:''});
 const delivered={...initial,...C.statusPatch(initial,'Entregado',user,'2026-11-22T01:30:00Z')};
 assert.deepEqual(elapsed(delivered,'2026-11-23'),{days:2,end:'2026-11-21'});
 const {['estadisticaResultadosV1.entrega']:entrega,...record}=delivered;
 const saved={...record,estadisticaResultadosV1:{entrega}};
 for(const status of ['Cobrado','Cobrado pendiente']){
  assert.deepEqual(elapsed({...saved,estado:status},'2026-12-02'),{days:2,end:'2026-11-21'});
 }
 const reopened={...saved,...C.statusPatch(saved,'Pendiente',user,'2026-11-23T12:00:00Z')};
 assert.deepEqual(elapsed(reopened,'2026-11-23'),{days:4,end:''});
});

test('las entregas históricas sin fecha real no muestran un plazo estimado',()=>{
 const legacy=work('a',{fechaAltaObra:'19/11/2026',estado:'Entregado',fcol_c:'2026-11-22'});
 const ctx={C,E:String,date:String};
 vm.runInNewContext(ui.slice(ui.indexOf('function deliveryCell('),ui.indexOf('function css(){'))+'\nglobalThis.cell=deliveryCell;',ctx);
 assert.match(ctx.cell(C.grouped([legacy])[0],'2026-11-23'),/title="Sin fecha real de entrega"[^>]*>—/);
 const historical={...legacy,estadoGestionV1:{estado:'Entregado',fecha:'2026-11-21T01:30:00Z'}};
 assert.match(ctx.cell(C.grouped([historical])[0],'2026-11-23'),/>1 día<\/span>/);
 assert.match(ui,/<th[^>]*>Prod\. prev\.<\/th><th[^>]*>Días hasta<br>entrega<\/th><th[^>]*>Col\. prev\.<\/th>/);
 assert.match(ui,/<th aria-label="Semana de aprobación">Semana de<br>aprobación<\/th>/);
 assert.match(ui,/productionDate\(g\)\+plannedDays\(g,'produccion'\)\+'<\/td><td>'\+deliveryCell\(g,today\)\+'<\/td><td>'\+placementDate\(g\)\+plannedDays\(g,'colocacion'\)/);
});

test('los dos plazos previstos parten del día local de la venta y pueden usar el alta histórica',()=>{
 const ctx={C,E:String,date:String};
 vm.runInNewContext(ui.slice(ui.indexOf('function plannedDays('),ui.indexOf('function css(){'))+'\nglobalThis.planned=plannedDays;',ctx);
 const group={fechaAprobacion:'2026-11-20T01:30:00Z',fechaAlta:'2026-11-16',produccionPrevista:'2026-11-23',colocacionPrevista:'2026-11-25'};
 assert.match(ctx.planned(group,'produccion'),/4 días desde la venta del 2026-11-19.*>4 días<\/span>/);
 assert.match(ctx.planned(group,'colocacion'),/6 días desde la venta del 2026-11-19.*>6 días<\/span>/);
 assert.match(ctx.planned({...group,fechaAprobacion:''},'produccion'),/7 días desde el alta del 2026-11-16/);
 assert.match(ctx.planned({...group,produccionPrevista:'2026-11-19'},'produccion'),/>0 días<\/span>/);
 assert.match(ctx.planned({...group,produccionPrevista:'2026-11-18'},'produccion'),/prevista es anterior.*>—<\/span>/);
 assert.equal(ctx.planned({...group,colocacionPrevista:''},'colocacion'),'');
 assert.equal(ctx.planned({...group,fechaAprobacion:'',fechaAlta:''},'produccion'),'');
});
test('cambiar a Entregado valida el estado que se mostraba al abrir el selector y libera foco al finalizar',async()=>{
 const f=uiFixture(),select=f.select('Entregado');let blurred=0;select.blur=()=>blurred++;select.__workGroup=C.grouped(f.consulta.works)[0];select.__expectedStates={a:'Pendiente'};
 f.consulta.works[0].estado='Cobrado pendiente';
 f.window.obrasFechaEstadoApiV1=async({estado,anteriores})=>{assert.equal(estado,'Entregado');assert.equal(anteriores.a,'Pendiente');throw Error('Otra persona actualizó la obra.');};
 await f.ctx.save(select);assert.match(f.S.error,/Otra persona/);assert.equal(blurred,1);assert.equal(f.consulta.works[0].estado,'Cobrado pendiente');
});
