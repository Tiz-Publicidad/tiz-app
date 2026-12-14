"use strict";

const admin = require("firebase-admin");
const {google} = require("googleapis");
const {onRequest} = require("firebase-functions/v2/https");
const layoutCore = require("./baseMadreLayoutV1");

const SPREADSHEET_ID = "1mOhuPKcMG8PO3QsY3g84WL4p3o43t4ilK8Jx1DHjF5M";
const SHEET = "Base de datos";
const ALLOWED_ORIGINS = new Set([
  "https://tiz-publicidad.github.io",
  "https://tiz---app.web.app",
  "https://tiz---app.firebaseapp.com",
]);

function cors(req, res) {
  const origin = req.get("origin");
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Vary", "Origin");
  }
  res.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
}
const text = (v) => String(v ?? "").trim();
const norm = (v) => text(v).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const otBase = (v) => { const m = text(v).match(/\d{4,7}/); return m ? String(Number(m[0])) : ""; };
const num = (v) => Number(v) || 0;
const approved = (v) => norm(v).startsWith("aprob");
function nextEmptyRow(values) {
  for (let i = values.length - 1; i >= 0; i--) {
    if (text(values[i]?.[0])) return i + 4;
  }
  return 3;
}
async function nextAvailableRow(sheets, start) {
  return layoutCore.nextFreeRow(start, {
    getGrid: async () => {
      const result = await sheets.spreadsheets.get({spreadsheetId:SPREADSHEET_ID,ranges:[`'${SHEET}'!A3:A`],includeGridData:true,fields:"sheets(properties(sheetId,title,gridProperties),data(startRow,rowMetadata(hiddenByUser)))"});
      const sheet = result.data.sheets?.find(s => s.properties.title === SHEET), properties = sheet?.properties;
      const hiddenRows = (sheet?.data || []).flatMap(d => (d.rowMetadata || []).flatMap((r,i) => r.hiddenByUser ? [d.startRow+i+1] : []));
      return {...properties?.gridProperties, sheetId:properties?.sheetId, hiddenRows};
    },
    readRows: async (first,last,count) => {
      const result = await sheets.spreadsheets.values.get({spreadsheetId:SPREADSHEET_ID,range:`'${SHEET}'!A${first}:${layoutCore.column(count-1)}${last}`,valueRenderOption:"FORMULA"});
      return result.data.values || [];
    },
    appendRows: async (sheetId,length) => sheets.spreadsheets.batchUpdate({spreadsheetId:SPREADSHEET_ID,requestBody:{requests:[{appendDimension:{sheetId,dimension:"ROWS",length}}]}})
  });
}

function totalBudget(p) {
  if (Array.isArray(p.items) && p.items.length) {
    const total = p.items.reduce((sum, item) => sum + num(item.precio || item.unitario) * num(item.cant || item.cantidad || 1), 0);
    if (total > 0) return total;
  }
  return num(p.importe || p.neto || p.total);
}
function budgetPayload(p, ot) {
  const logistics = p.entregaLogistica || p.logistica || {};
  const neto = Math.round((totalBudget(p) + Number.EPSILON) * 100) / 100;
  return {
    ot,
    descripcion:text(p.desc || p.descripcion),
    contacto:text(logistics.contacto || logistics.retira || p.contacto),
    cliente:text(p.cliente),
    neto,
    bruto:Math.round(neto * (1 + (num(p.ivaPct || p.iva || 21) || 21) / 100) * 100) / 100,
  };
}
function isoWeek(date = new Date()) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const start = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil((((d - start) / 86400000) + 1) / 7);
}
function shortDate(value) {
  const raw = text(value);
  const match = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (match) return `${String(match[1]).padStart(2,"0")}/${String(match[2]).padStart(2,"0")}/${String(match[3]).slice(-2)}`;
  return new Intl.DateTimeFormat("es-AR", {day:"2-digit", month:"2-digit", year:"2-digit"}).format(new Date());
}
function approvalDate(p) {
  const stamp=p.fechaAprobacion||p.insumosVentasAprobados?.aprobadoEn;
  const value=stamp?require('./insumosCotizacionCoreV1').argentinaDay(stamp).split('-').reverse().join('/'):p.fecha;
  return shortDate(value);
}
async function operator(req) {
  const header = req.get("authorization") || "";
  if (!header.startsWith("Bearer ")) throw Object.assign(new Error("Falta iniciar sesión"), {status:401});
  const decoded = await admin.auth().verifyIdToken(header.slice(7));
  const email = text(decoded.email).toLowerCase();
  if (!email.endsWith("@tizpublicidad.com") && email !== "reta.paulo@gmail.com") throw Object.assign(new Error("Usuario sin permiso"), {status:403});
  return email;
}
async function findBudget(db, requestedOt, presupuestoId) {
  const budgets = db.collection("presupuestos");
  if (presupuestoId) {
    if (presupuestoId.includes("/")) throw Object.assign(new Error("Identificador de presupuesto inválido"), {status:400});
    const doc = await budgets.doc(presupuestoId).get();
    if (!doc.exists) return null;
    const p = doc.data();
    if (otBase(p.nro || p.nroPresupuesto || p.cotizacionBase) !== requestedOt ||
        !approved(p.estado || p.status || p.estadoRevision)) {
      throw Object.assign(new Error("El presupuesto no está aprobado para la OT solicitada"), {status:409});
    }
    return {...p, id:doc.id};
  }
  const snap = await budgets.limit(2000).get();
  return snap.docs.map((doc) => ({id:doc.id, ...doc.data()}))
    .filter((p) => otBase(p.nro || p.nroPresupuesto || p.cotizacionBase) === requestedOt && approved(p.estado || p.status || p.estadoRevision))
    .sort((a,b) => text(b.revision || "").localeCompare(text(a.revision || ""), undefined, {numeric:true}))[0] || null;
}
async function findObra(db, requestedOt, obraId) {
  if (obraId) {
    const direct = await db.collection("obras").doc(text(obraId)).get();
    if (direct.exists && otBase(direct.data().ot || direct.data().nroCotizacion || direct.data().infoPresupuesto?.nro) === requestedOt) return {id:direct.id, ...direct.data()};
    throw Object.assign(new Error("La obra no corresponde a la OT solicitada"), {status:409});
  }
  const snap = await db.collection("obras").limit(2500).get();
  return snap.docs.map((doc) => ({id:doc.id, ...doc.data()}))
    .find((o) => otBase(o.ot || o.nroCotizacion || o.infoPresupuesto?.nro) === requestedOt) || null;
}
function dateIso(value) {
  const raw = text(value);
  if (!raw) return "";
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0,10);
  const match = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (!match) return "";
  let year = Number(match[3]); if (year < 100) year += 2000;
  return `${year}-${String(match[2]).padStart(2,"0")}-${String(match[1]).padStart(2,"0")}`;
}
function sheetDate(value) {
  const iso = dateIso(value); if (!iso) return "";
  const [year,month,day] = iso.split("-"); return `${day}/${month}/${year}`;
}
function weekFromDate(value) {
  const iso = dateIso(value); if (!iso) return "";
  const [year,month,day] = iso.split("-").map(Number);
  return isoWeek(new Date(year, month - 1, day));
}
function invoiceNumber(invoice = {}) { return text(invoice.numeroCompleto || invoice.nroFactura || invoice.numero || invoice.cbteNro).replace(/^(\d+)\.0+$/, "$1"); }
function fiscalIdentity(value) {
  const match = text(value).replace(/^(\d+)\.0+$/, "$1").match(/^(?:(\d{1,5})-)?(\d{1,8})$/);
  return match && Number(match[2]) > 0 ? {pv:Number(match[1] || 0), n:Number(match[2])} : null;
}
function sameInvoiceNumbers(left, right) {
  const a = text(left).split(/\s*\/\s*/).map(fiscalIdentity), b = text(right).split(/\s*\/\s*/).map(fiscalIdentity);
  if (a.length !== b.length || a.some(x=>!x) || b.some(x=>!x)) return false;
  const used = new Set();
  return a.every(x=>{const candidates=b.map((y,i)=>!used.has(i)&&x.n===y.n&&(!x.pv||!y.pv||x.pv===y.pv)?i:-1).filter(i=>i>=0);if(candidates.length!==1)return false;used.add(candidates[0]);return true});
}
function invoicesFrom(obra = {}) {
  const all = [
    ...(Array.isArray(obra.facturasBaseMadre) ? obra.facturasBaseMadre : []),
    ...(Array.isArray(obra.comprobantesArca) ? obra.comprobantesArca : []),
    ...(Array.isArray(obra.facturasArca) ? obra.facturasArca : []),
    ...(Array.isArray(obra.facturasManual) ? obra.facturasManual : []),
  ];
  if (obra.facturaArca) all.push(obra.facturaArca);
  const seen = new Set();
  return all.filter((invoice) => {
    const key = invoiceNumber(invoice).replace(/\D/g, "") + ':' + (invoice.cbteTipo || invoice.familia || 'factura');
    if (!key || seen.has(key)) return false;
    seen.add(key); return true;
  }).sort((a,b) => dateIso(a.fecha).localeCompare(dateIso(b.fecha)));
}
async function syncBilling({db, sheets, requestedOt, obraId, email}) {
  const obra = await findObra(db, requestedOt, obraId);
  if (!obra) throw Object.assign(new Error(`No se encontró la obra ${requestedOt}`), {status:404});
  const layout = await layoutCore.read(sheets, SPREADSHEET_ID, SHEET,layoutCore.workNames);
  const statusColumn=layoutCore.column(layout.status),lastColumn=layoutCore.column(Math.max(layout.status,24));
  const otColumn = layoutCore.column(layout.ot);
  const lookup = await sheets.spreadsheets.values.get({spreadsheetId:SPREADSHEET_ID, range:`'${SHEET}'!${otColumn}3:${otColumn}`});
  const matchingRows = (lookup.data.values || []).map((row,index) => otBase(row?.[0]) === requestedOt ? index + 3 : 0).filter(Boolean);
  if (matchingRows.length > 1) throw Object.assign(new Error(`La OT ${requestedOt} tiene varias filas en Base Madre. No se modificó ninguna: conciliá por factura.`), {status:409});
  const found = matchingRows.length ? matchingRows[0] - 3 : -1;
  if (found < 0) throw Object.assign(new Error(`La OT ${requestedOt} todavía no existe en Base de datos`), {status:409});
  const rowNumber = found + 3;
  const current = await sheets.spreadsheets.values.get({spreadsheetId:SPREADSHEET_ID, range:`'${SHEET}'!A${rowNumber}:${lastColumn}${rowNumber}`, valueRenderOption:"FORMATTED_VALUE"});
  const fullRow = current.data.values?.[0] || [], cell = fullRow.slice(17);
  const clientNames=[obra.cliente];
  if (obra.clienteId) {const c=await db.collection('clientes').doc(text(obra.clienteId)).get();if(c.exists){const d=c.data();clientNames.push(d.nombre,d.razonSocial,d.razon_social,d.nombreFiscal)}}
  if (!text(fullRow[layout.cliente]) || !clientNames.some(name=>norm(name)===norm(fullRow[layout.cliente]))) throw Object.assign(new Error('El cliente de Base Madre no coincide con la obra'), {status:409});
  const invoices = invoicesFrom(obra);
  const hasCredit = invoices.some((invoice) => norm(invoice.familia) === "credito" || [3,8,203,208].includes(Number(invoice.cbteTipo)));
  if (hasCredit) throw Object.assign(new Error('La obra tiene nota de crédito: conservar y conciliar sus comprobantes por separado'), {status:409});
  const payments = Array.isArray(obra.cobros) ? obra.cobros : [];
  const lastInvoice = invoices[invoices.length - 1] || {};
  const lastPayment = [...payments].sort((a,b) => dateIso(a.fecha).localeCompare(dateIso(b.fecha))).pop() || {};
  const due = invoices.map((x) => dateIso(x.fechaPrevistaCobro || x.fechaVencimientoPago)).filter(Boolean).sort()[0]
    || dateIso(obra.fechaPrevistaCobro || obra.finanzas?.fechaPrevistaCobro);
  const numbers = invoices.map(invoiceNumber).filter(Boolean).join(" / ") || text(obra.nrfc);
  if (text(cell[1]) && numbers && !sameInvoiceNumbers(cell[1], numbers)) {
    throw Object.assign(new Error(`La OT ${requestedOt} tiene otro número de FC en Base Madre. No se sobrescribió.`), {status:409});
  }
  const paid = payments.reduce((sum,p) => sum + num(p.importe) + num(p.retenciones), 0);
  const invoiced = invoices.reduce((sum,invoice) => sum + num(invoice.total || invoice.neto), 0);
  const data = [];
  if (numbers && !text(cell[1])) data.push({range:`'${SHEET}'!S${rowNumber}`, values:[[numbers]]});
  const invoiceDate=sheetDate(lastInvoice.fecha || obra.ffc);
  if (invoiceDate && !text(cell[0])) data.push({range:`'${SHEET}'!R${rowNumber}`, values:[[invoiceDate]]});
  if (due && !text(cell[2])) data.push({range:`'${SHEET}'!T${rowNumber}`, values:[[sheetDate(due)]]});
  if (due && !text(cell[3])) data.push({range:`'${SHEET}'!U${rowNumber}`, values:[[weekFromDate(due)]]});
  if (lastPayment.fecha && !text(cell[4])) data.push({range:`'${SHEET}'!V${rowNumber}`, values:[[weekFromDate(lastPayment.fecha)]]});
  const status=norm(fullRow[layout.status]);
  const statusRange=`'${SHEET}'!${statusColumn}${rowNumber}`;
  if (((invoiced > 0 && paid >= invoiced - 0.01) || norm(obra.cobranzaEstadoManual) === "cobrado") && status !== 'cobrado') data.push({range:statusRange, values:[["Cobrado"]]});
  else if (!hasCredit && (paid > 0 || norm(obra.cobranzaEstadoManual) === "cobrado pendiente") && status !== 'cobrado') data.push({range:statusRange, values:[["Cobrado pendiente"]]});
  if (data.length) {
    const formulas=await sheets.spreadsheets.values.get({spreadsheetId:SPREADSHEET_ID,range:`'${SHEET}'!A${rowNumber}:${lastColumn}${rowNumber}`,valueRenderOption:'FORMULA'});
    const cells=formulas.data.values?.[0]||[];
    for(let i=data.length-1;i>=0;i--){const address=data[i].range.match(/!([A-Z]+)/)[1],column=address===statusColumn?layout.status:address.charCodeAt(0)-65;if(text(cells[column]).startsWith('=')){if(address==='U'){data.splice(i,1);continue}throw Object.assign(new Error('La celda de destino contiene una fórmula; revisar antes de actualizar'),{status:409})}}
    if(data.length)await sheets.spreadsheets.values.batchUpdate({spreadsheetId:SPREADSHEET_ID, requestBody:{valueInputOption:"USER_ENTERED", data}});
  }
  const signature = [numbers, lastInvoice.fecha || obra.ffc || "", due, payments.length, paid, obra.cobranzaEstadoManual || "", obra.estadoGestionFactCob || ""].join("|");
  const mark = {baseMadreFactCobSyncAt:new Date().toISOString(), baseMadreFactCobSignature:signature, baseMadreRow:rowNumber, baseMadreFactCobSyncVersion:"BACKEND-V121", baseMadreFactCobSyncBy:email};
  await db.collection("obras").doc(obra.id).set(mark, {merge:true});
  return {ok:true, row:rowNumber, mode:"billing", updated:data.length > 0, numeroFactura:numbers};
}

exports.sincronizarBaseMadreV120 = onRequest({region:"us-central1", invoker:"public", timeoutSeconds:60, memory:"512MiB", concurrency:8}, async (req, res) => {
  cors(req, res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (req.method !== "POST") return res.status(405).json({ok:false, error:"Método no permitido"});
  try {
    if (text(req.body?.mode).toLowerCase().startsWith('production-materials-')) return await require('./materialesProduccionApiV1').handle(req,res);
    if (text(req.body?.mode).toLowerCase() === 'obras-consulta-list') return await require('./obrasConsultaV1').handle(req,res);
    if (text(req.body?.mode).toLowerCase().startsWith('quote-materials-')) return await require('./insumosCotizacionApiV1').handle(req,res);
    if (["secretary-list", "secretary-save"].includes(text(req.body?.mode).toLowerCase())) return await require("./clemenSecretariaApiV1").handle(req,res);
    if (["operations-list", "operations-save"].includes(text(req.body?.mode).toLowerCase())) return await require("./operacionesV1").handle(req,res);
    if (["quality-checklist-save", "quality-checklist-pdf", "quality-checklist-list", "quality-checklist-mother", "quality-checklist-record-save", "quality-checklist-obras-sync", "quality-checklist-obras-save"].includes(text(req.body?.mode).toLowerCase())) {
      return await require("./calidadChecklistApiV2.js").handle(req, res);
    }
    if (["preliminary-list", "preliminary-save", "preliminary-weekly"].includes(text(req.body?.mode).toLowerCase())) return await require("./analisisPreliminarApiV1.js").handle(req,res);
    const email = await operator(req);
    const requestedOt = otBase(req.body?.ot);
    const db = admin.firestore();
    const auth = new google.auth.GoogleAuth({scopes:["https://www.googleapis.com/auth/spreadsheets"]});
    const sheets = google.sheets({version:"v4", auth});
    if (['obras-fecha-estado','obras-fecha-reintentar'].includes(req.body?.mode)) {
      res.set('Cache-Control','no-store');
      return res.json(await require('./obrasSeguimientoApiV2').handleStatusDate(db,sheets,{spreadsheetId:SPREADSHEET_ID,sheetId:306299488,sheet:SHEET},req.body,email));
    }
    if (text(req.body?.mode).toLowerCase() === "read-statistics") {
      res.set("Cache-Control", "no-store");
      return res.json(await require("./estadisticaSourceV1").load(sheets,email));
    }
    if (text(req.body?.mode).toLowerCase() === "read-quality") {
      const rows=(await layoutCore.readWorks(sheets,SPREADSHEET_ID,SHEET))
        .filter(r => ["pendiente", "cobrado pendiente"].includes(norm(r.status)) && (r.ot || r.desc || r.cliente));
      return res.json({ok:true, rows, leidoEn:new Date().toISOString()});
    }
    if (["read-billing", "read-obras"].includes(text(req.body?.mode).toLowerCase())) {
      if (email !== "info@tizpublicidad.com" && email !== "giancarlo.pareja@tizpublicidad.com" && email !== "reta.paulo@gmail.com" && email !== "pablo.aciar@tizpublicidad.com") {
        throw Object.assign(new Error("Sin permiso para conciliar facturación"), {status:403});
      }
      const works = text(req.body?.mode).toLowerCase() === "read-obras";
      const result = await sheets.spreadsheets.values.get({
        spreadsheetId:SPREADSHEET_ID, range:`'${SHEET}'!A2:${works ? 'AL' : 'Z'}`, valueRenderOption:"FORMATTED_VALUE"
      });
      res.set("Cache-Control", "no-store");
      return res.json({ok:true, rows:result.data.values || [], firstRow:2, ...(works ? {spreadsheetId:SPREADSHEET_ID,sheet:SHEET,readAt:new Date().toISOString()} : {})});
    }
    if (!requestedOt) throw Object.assign(new Error("Falta una OT válida"), {status:400});
    if (text(req.body?.mode).toLowerCase() === "billing") {
      return res.json(await syncBilling({db, sheets, requestedOt, obraId:req.body?.obraId, email}));
    }
    const p = await findBudget(db, requestedOt, text(req.body?.presupuestoId));
    if (!p) throw Object.assign(new Error(`No se encontró la OT aprobada ${requestedOt}`), {status:404});
    const payload = budgetPayload(p, requestedOt);
    if (!payload.cliente || payload.neto <= 0) throw Object.assign(new Error("La OT no tiene cliente o importe válido"), {status:422});
    const layout = await layoutCore.read(sheets, SPREADSHEET_ID, SHEET,layoutCore.approvalNames);
    const otColumn = layoutCore.column(layout.ot);
    const lookup = await sheets.spreadsheets.values.get({spreadsheetId:SPREADSHEET_ID, range:`'${SHEET}'!${otColumn}3:${otColumn}`});
    const values = lookup.data.values || [];
    const matches = values.map((r,i)=>otBase(r?.[0])===requestedOt?i:-1).filter(i=>i>=0);
    if(matches.length>1)throw Object.assign(new Error("La OT tiene varias filas en Base Madre; revisar antes de sincronizar"),{status:409});
    const found = matches[0] ?? -1;
    let rowNumber = found >= 0 ? found + 3 : nextEmptyRow(values);
    const date = approvalDate(p);
    const [dd,mm,yy] = date.split("/").map(Number);
    const week = isoWeek(new Date(2000 + yy, mm - 1, dd));
    if (found < 0) rowNumber = await nextAvailableRow(sheets, rowNumber);
    else {
      const existing = await sheets.spreadsheets.values.get({spreadsheetId:SPREADSHEET_ID,range:`'${SHEET}'!A${rowNumber}:AL${rowNumber}`});
      const cells = existing.data.values?.[0] || [];
      const sheetClient = norm(cells[layout.cliente]);
      const knownClient = Number(p.baseMadreRow) === rowNumber && text(p.baseMadreClienteSincronizado);
      if (otBase(cells[layout.ot]) !== requestedOt ||
          (sheetClient !== norm(payload.cliente) && (!knownClient || sheetClient !== norm(knownClient)))) {
        throw Object.assign(new Error("La fila de Base Madre no coincide con la OT y su cliente"), {status:409});
      }
    }
    const data=layoutCore.approvalData(SHEET,rowNumber,payload,date,week,layout);
    if(found<0)data.push({range:`'${SHEET}'!${layoutCore.column(layout.status)}${rowNumber}`,values:[["Pendiente"]]});
    await sheets.spreadsheets.values.batchUpdate({spreadsheetId:SPREADSHEET_ID,requestBody:{valueInputOption:"USER_ENTERED",data}});
    const verify = await sheets.spreadsheets.values.get({spreadsheetId:SPREADSHEET_ID, range:`'${SHEET}'!A${rowNumber}:${layoutCore.column(Math.max(...Object.values(layout)))}${rowNumber}`, valueRenderOption:"UNFORMATTED_VALUE"});
    const actual = verify.data.values?.[0] || [];
    if (otBase(actual[layout.ot]) !== requestedOt || norm(actual[layout.cliente]) !== norm(payload.cliente)) throw new Error("La verificación final de la fila falló");
    const amountMatches = (column, expected) => typeof actual[column] === "number" &&
      Math.round(actual[column] * 100) === Math.round(expected * 100);
    if (!amountMatches(layout.neto, payload.neto) || !amountMatches(layout.bruto, payload.bruto)) {
      throw new Error("El neto o bruto de TIZ 2026 no coincide con el presupuesto aprobado");
    }
    if (text(actual[layout.descripcion]) !== payload.descripcion || text(actual[layout.contacto]) !== payload.contacto) {
      throw new Error("La descripción o el contacto de TIZ 2026 no coincide con el presupuesto aprobado");
    }
    const mark = {baseMadreSyncAt:new Date().toISOString(), baseMadreRow:rowNumber, baseMadreSpreadsheetId:SPREADSHEET_ID, baseMadreSyncVersion:"BACKEND-V120", baseMadreSyncBy:email};
    const presupuestoRef = db.collection("presupuestos").doc(p.id);
    const saved = await db.runTransaction(async tx => {
      const current = (await tx.get(presupuestoRef)).data();
      if (!current || !approved(current.estado || current.status || current.estadoRevision) ||
          otBase(current.nro || current.nroPresupuesto || current.cotizacionBase) !== requestedOt) return false;
      if (current.baseMadrePrecioPendiente !== p.baseMadrePrecioPendiente ||
          JSON.stringify(budgetPayload(current, requestedOt)) !== JSON.stringify(payload)) {
        // Another request may have cleared the new revision before this stale write finished.
        if (!current.baseMadrePrecioPendiente) {
          tx.set(presupuestoRef, {baseMadrePrecioPendiente:new Date().toISOString()}, {merge:true});
        }
        return false;
      }
      tx.set(presupuestoRef, {...mark, baseMadrePrecioPendiente:null,baseMadreClienteSincronizado:payload.cliente}, {merge:true});
      return true;
    });
    if (!saved) throw Object.assign(new Error("El presupuesto cambió durante la sincronización; se reintentará la versión vigente"), {status:409});
    if (p.obraId) await db.collection("obras").doc(p.obraId).set(mark, {merge:true});
    return res.json({ok:true, row:rowNumber, updated:found >= 0, syncedAt:mark.baseMadreSyncAt, payload, actual:{fecha:actual[layout.fecha], semana:actual[layout.semana], ot:actual[layout.ot], descripcion:actual[layout.descripcion], contacto:actual[layout.contacto], cliente:actual[layout.cliente], neto:actual[layout.neto], bruto:actual[layout.bruto], estado:actual[layout.status]}});
  } catch (error) {
    console.error("Base Madre V120", error);
    return res.status(error.status || 502).json({ok:false, error:error.message || "No se pudo sincronizar la Base Madre"});
  }
});
