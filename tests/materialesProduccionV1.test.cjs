'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),C=require('../functions/materialesProduccionCoreV1'),A=require('../functions/materialesProduccionApiV1');
const quote={id:'q',estado:'Aprobado',nro:'4781',cliente:'Miniso',insumosVentasAprobados:{items:[{codigo:'000188',descripcion:'Acrílico rojo',cantidad:1,unidad:'M²',costoTotal:50},{descripcion:'Varios',cantidad:null,unidad:'UNID',costoTotal:null}]}},work={id:'w',ot:'4781',cliente:'Miniso',presupuestoId:'q',estado:'Pendiente',gestionSectores:{produccion:{sheetId:'123456789012345678901234567890'}}};
function fixture(meta={properties:{title:'OT 004781 - HOJA DE PRODUCCIÓN'},sheets:[{properties:{sheetId:0,title:'FICHA'}},{properties:{sheetId:5,title:'Rev 1'}}]},q=quote,w=work){const writes=[],batches=[],ref={get:async()=>({exists:true,id:w.id,data:()=>w}),set:async data=>writes.push(data)},db={collection:name=>name==='obras'?{doc:()=>ref}:{get:async()=>({docs:[{id:q.id,data:()=>q}]})}},api={sheets:{spreadsheets:{get:async()=>({data:meta}),batchUpdate:async r=>batches.push(r)}},drive:{}};return {db,api,writes,batches};}
test('los bloques de Ventas, Costos, Producción y Pañol conservan permisos independientes',()=>{
 assert.ok(C.PRODUCTION.every(email=>C.sector(email)==='produccion'));
 assert.equal(C.sector(C.STORE[0]),'panol');
 assert.ok(C.SALES.every(email=>C.sector(email)==='ventas'));
 const protections=C.protections(42).map(r=>r.addProtectedRange.protectedRange);
 const p=Object.fromEntries(protections.map(range=>[range.description.split(':')[1],range]));
 assert.deepEqual(p.ventas.editors.users,[...C.SALES_GOOGLE,...C.AUTOMATION]);
 assert.deepEqual(p.costos.editors.users,[...C.SALES_GOOGLE,...C.COST_EDITORS,...C.AUTOMATION]);
 assert.deepEqual(p.costos.range,C.range(42,4,504,4,6));
 assert.equal(p.ventas.range.endColumnIndex,p.costos.range.startColumnIndex);
 assert.deepEqual(p.produccion.editors.users,[...C.PRODUCTION,...C.AUTOMATION]);
 assert.deepEqual(p.panol.editors.users,[...C.STORE,...C.AUTOMATION]);
 assert.equal(p.costos.warningOnly,false);
 assert.equal(p.panol.editors.domainUsersCanEdit,false);
 assert.equal(p.estructura.unprotectedRanges[0].endColumnIndex,18);
});
test('el preparador puede crear y verificar la solapa con acceso de lectura a Firestore sin necesitar escribir una caché auxiliar',async()=>{const f=fixture();const r=await A.ensure(f.db,{obraId:'w'},C.SALES[0],{api:f.api,skipEditors:true,newSheetId:42,skipWorkCache:true});assert.equal(r.ok,true);assert.equal(f.batches.length,1);assert.equal(f.writes.length,0);});
test('Ventas sale de su presupuesto aprobado, conserva varios y no convierte cantidades o costos desconocidos en cero',()=>{assert.deepEqual(C.salesRows(quote,work),[['000188','Acrílico rojo',1,'M²',50,50],['','Varios','','UNID','','']]);const q=JSON.parse(JSON.stringify(quote));q.insumosVentasAprobados.items[0].descripcion='=SUM(1,2)';const requests=C.initialize(42,work,C.salesRows(q,work),{obraId:'w'}),row=requests.find(r=>r.updateCells?.range.startRowIndex===4&&r.updateCells.range.startColumnIndex===0);assert.equal(row.updateCells.rows[0].values[1].userEnteredValue.stringValue,'=SUM(1,2)');});
test('se crea la segunda solapa sin modificar FICHA, las revisiones ni inventar entregas reales',async()=>{const f=fixture();const r=await A.ensure(f.db,{obraId:'w'},C.PRODUCTION[0],{api:f.api,skipEditors:true,newSheetId:42});assert.equal(r.creada,true);const requests=f.batches[0].requestBody.requests;assert.equal(requests[0].addSheet.properties.index,1);assert.equal(requests[0].addSheet.properties.title,C.TITLE);assert.ok(requests.every(r=>!r.deleteSheet&&!r.deleteDimension&&!r.updateCells||r.updateCells.range.sheetId===42));const seed=requests.filter(r=>r.updateCells?.range.startRowIndex===4);assert.ok(seed.some(r=>r.updateCells.range.startColumnIndex===6));assert.ok(!seed.some(r=>r.updateCells.range.startColumnIndex===11));assert.equal(f.writes[0].materialesProduccionSheet.sheetId,42);});
test('sincronizar Ventas sólo cambia A:F; las cantidades y notas de Producción y Pañol permanecen intactas',async()=>{const metadata={metadataKey:C.KEY,metadataValue:JSON.stringify({version:2,obraId:'w',salesHash:'anterior'})},meta={properties:{title:'OT 004781 - HOJA DE PRODUCCIÓN'},sheets:[{properties:{sheetId:42,title:C.TITLE},developerMetadata:[metadata]}]},f=fixture(meta);await A.ensure(f.db,{obraId:'w'},C.SALES[0],{api:f.api,skipEditors:true});const writes=f.batches[0].requestBody.requests.filter(r=>r.updateCells?.range.startColumnIndex===0).map(r=>r.updateCells);assert.equal(writes.length,1);assert.equal(writes[0].range.startColumnIndex,0);assert.equal(writes[0].range.endColumnIndex,6);assert.equal(writes[0].rows.length,500);});
test('Producción y Pañol no actualizan el bloque de Ventas ni aceptan filas o permisos falsificados en la API',async()=>{const metadata={metadataKey:C.KEY,metadataValue:JSON.stringify({version:2,obraId:'w',salesHash:'anterior'})},meta={properties:{title:'OT 004781 - HOJA DE PRODUCCIÓN'},sheets:[{properties:{sheetId:42,title:C.TITLE},developerMetadata:[metadata]}]};for(const email of [C.PRODUCTION[0],C.STORE[0]]){const f=fixture(meta),r=await A.ensure(f.db,{obraId:'w'},email,{api:f.api,skipEditors:true});assert.equal(r.ventasPendientes,true);assert.ok(f.batches[0].requestBody.requests.every(r=>!r.updateCells||r.updateCells.range.startColumnIndex===18));await assert.rejects(A.ensure(f.db,{obraId:'w',ventas:[]},email,{api:f.api,skipEditors:true}),/no acepta datos de otro sector/);}});
test('un presupuesto borrador, una solapa ajena y una vinculación a otro número de OT no se sobrescriben',async()=>{let f=fixture(undefined,{...quote,estado:'Borrador'});await assert.rejects(A.ensure(f.db,{obraId:'w'},C.SALES[0],{api:f.api,skipEditors:true}),/borrador/);assert.equal(f.batches.length,0);for(const meta of [{properties:{title:'OT 9999 - HOJA DE PRODUCCIÓN'},sheets:[]},{properties:{title:'OT 4781 - HOJA DE PRODUCCIÓN'},sheets:[{properties:{sheetId:42,title:C.TITLE}}]}]){f=fixture(meta);await assert.rejects(A.ensure(f.db,{obraId:'w'},C.SALES[0],{api:f.api,skipEditors:true}));assert.equal(f.batches.length,0);}});
test('la comparación usa claves por código normalizado y unidad, agrupa entregas y muestra pendientes sin declarar EX automáticamente',()=>{const f=C.formulas(5);assert.match(f[0],/COUNTIFS/);assert.match(f[1],/COUNTIFS/);assert.match(f[2],/SUMIF/);assert.match(f[3],/U5-T5/);assert.match(f[4],/P5="EX"/);assert.match(f[4],/Completar cantidad/);assert.match(f[5],/IFERROR\(VALUE\(A5\)/);assert.match(f[5],/UPPER\(TRIM\(D5\)\)/);});
test('se conceden permisos de archivo a las personas indicadas sin mensajes ni acceso público, respetando los permisos existentes',async()=>{const grants=[],updates=[],drive={files:{get:async()=>({data:{owners:[{emailAddress:C.SALES[0]}],permissions:[{emailAddress:C.SALES[0],role:'owner',id:'owner'},{emailAddress:C.PRODUCTION[0],role:'reader',id:'pablo'}]}})},permissions:{create:async r=>grants.push(r),update:async r=>updates.push(r)}};await A.ensureEditors(drive,'sheet');assert.equal(updates[0].permissionId,'pablo');assert.equal(grants.length,7);assert.ok(grants.some(g=>g.requestBody.emailAddress===C.COST_EDITORS[0]));assert.ok(grants.every(g=>g.sendNotificationEmail===false&&g.requestBody.type==='user'&&g.requestBody.role==='writer'));drive.files.get=async()=>({data:{owners:[{emailAddress:C.PRODUCTION[0]}]}});await assert.rejects(A.ensureEditors(drive,'sheet'),/propietario/);});
test('en una OT existente se ajustan únicamente las protecciones de Ventas y Costos',async()=>{
 const metadata={metadataKey:C.KEY,metadataValue:JSON.stringify({version:2,obraId:'w'})};
 const sales={description:C.KEY+':ventas',protectedRangeId:7};
 const manual={description:'Otra protección',protectedRangeId:11};
 const tab={properties:{sheetId:42,title:C.TITLE},developerMetadata:[metadata],protectedRanges:[sales,manual]};
 const f=fixture({properties:{title:'OT 004781 - HOJA DE PRODUCCIÓN'},sheets:[tab]});
 f.api.drive.files={get:async()=>({data:{permissions:[{emailAddress:C.COST_EDITORS[0],role:'writer'}]}})};
 const target={id:'w',ot:'4781',sheetUrl:'https://docs.google.com/spreadsheets/d/'+work.gestionSectores.produccion.sheetId+'/edit'};
 assert.equal(await A.updateExistingCostAccess(target,{api:f.api}),true);
 const requests=f.batches[0].requestBody.requests;
 assert.equal(requests.length,2);
 assert.equal(requests[0].updateProtectedRange.protectedRange.protectedRangeId,7);
 assert.deepEqual(requests[1].addProtectedRange.protectedRange.range,C.range(42,4,504,4,6));
 await assert.rejects(A.updateExistingCostAccess({...target,id:'otra'},{api:f.api}),/otra obra/);
 assert.equal(f.batches.length,1);
});
test('el reintento comparte la sincronización de las dos solapas y conserva el acceso de Calidad',()=>{
 const src=fs.readFileSync(require.resolve('../operacionesV31.js'),'utf8'),html=fs.readFileSync(require.resolve('../index.html'),'utf8'),backend=fs.readFileSync(require.resolve('../functions/baseMadreBackendV120.js'),'utf8'),ui=fs.readFileSync(require.resolve('../materialesProduccionV1.js'),'utf8');
 assert.match(src,/await window\.syncProductionOtDocumentV315\(o,\{automatic:true\}\)/);
 assert.match(src,/await syncProtectedMaterials\(\{\.\.\.o,id\}\)/);
 assert.match(src,/if\(sector==='Producción'\)await syncProtectedMaterials\(o\)/);
 assert.match(html,/window.materialesProduccionApiV1/);
 assert.match(backend,/production-materials-/);
 assert.match(ui,/'calidad'/);
 assert.doesNotMatch(ui,/isAdmin/);
});

test('la migración inserta sólo el unitario, conserva columnas operativas y no se repite',async()=>{
 const metadata={metadataKey:C.KEY,metadataValue:JSON.stringify({version:1,obraId:'w',salesHash:'anterior'})},meta={properties:{title:'OT 004781 - HOJA DE PRODUCCIÓN'},sheets:[{properties:{sheetId:42,title:C.TITLE},developerMetadata:[metadata]}]},f=fixture(meta);
 await A.ensure(f.db,{obraId:'w'},C.SALES[0],{api:f.api,skipEditors:true});const req=f.batches[0].requestBody.requests;assert.equal(req.filter(r=>r.insertDimension).length,1);assert.equal(req.find(r=>r.insertDimension).insertDimension.range.startIndex,4);assert.ok(!req.some(r=>r.deleteDimension||r.deleteSheet));assert.ok(req.filter(r=>r.updateCells?.range.startRowIndex===4).every(r=>r.updateCells.range.endColumnIndex===6||r.updateCells.range.startColumnIndex===18));
 assert.ok(req.some(r=>r.createDeveloperMetadata?.developerMetadata.metadataId===1711182026));
 meta.sheets[0].developerMetadata.push({metadataKey:C.UNIT_KEY,metadataValue:'2'});const f2=fixture(meta);await A.ensure(f2.db,{obraId:'w'},C.SALES[0],{api:f2.api,skipEditors:true});assert.ok(!f2.batches[0].requestBody.requests.some(r=>r.insertDimension));
 const f3=fixture(meta);await assert.rejects(A.ensure(f3.db,{obraId:'w'},C.PRODUCTION[0],{api:f3.api,skipEditors:true}),/Ventas debe actualizar/);assert.equal(f3.batches.length,0);
});
test('cada fila contiene cantidad, unitario manual exacto y total, todos numéricos',()=>{
 const row=C.salesRows({insumosVentasAprobados:{items:[{codigo:'132',descripcion:'Caño',cantidad:31.52,unidad:'MTS LINEALES',costoUnitarioPrevisto:2500,costoTotal:78800,costoOrigen:'manual',precioPrevisto:'2500'}]}})[0];assert.deepEqual(row,['132','Caño',31.52,'MTS LINEALES',2500,78800]);assert.equal(row[2]*row[4],row[5]);const req=C.initialize(42,work,[row],{version:2,obraId:'w'});const write=req.find(r=>r.updateCells?.range.startRowIndex===4&&r.updateCells.range.startColumnIndex===0).updateCells;assert.equal(write.rows[0].values[4].userEnteredValue.numberValue,2500);assert.equal(write.rows[0].values[5].userEnteredValue.numberValue,78800);assert.ok(write.rows[0].values.slice(4).every(v=>v.note.includes('manual')&&!v.userEnteredFormat.numberFormat.pattern.includes('manual')));
 for(const r of req.filter(r=>r.updateCells))assert.ok(r.updateCells.rows.every(row=>row.values.length===r.updateCells.range.endColumnIndex-r.updateCells.range.startColumnIndex));
 assert.equal(C.HEADERS.length,26);assert.match(C.formulas(5)[0],/Z5/);assert.match(C.formulas(5)[0],/\$X\$5/);assert.match(C.formulas(5)[1],/\$I\$5/);assert.match(C.formulas(5)[2],/\$N\$5/);
});

test('las fórmulas respetan el separador regional y conservan las comas de los textos',()=>{
 const f=C.formulas(5,'pt_BR');assert.match(f[0],/^=IF\(Z5="";"";/);assert.match(f[1],/\$I\$5/);assert.match(f[4],/Completar cantidad, unidad, CD\/EX y fecha/);assert.doesNotMatch(f.join('\n').replace(/"(?:""|[^"])*"/g,''),/,/);assert.match(C.formulas(5,'en_US')[0],/Z5="","",/);
});
