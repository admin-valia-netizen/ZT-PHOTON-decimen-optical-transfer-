import QRCode from "qrcode";
import { PROFILES, SLOT_MS, WARMUP_MS, probe, parseProbe, createScores, record, rank,
  feedback, parseFeedback, endMarker, parseEnd } from "./tuning.mjs";

const el = id => document.getElementById(id);
const role = new URLSearchParams(location.search).get("role");
const canvas = el("qr"), video = el("video"), status = el("status");
const start = el("start"), cancel = el("cancel"), scan = el("scan"), open = el("openTool");
const decoder = new TextDecoder();
let session = null, scores = createScores(), selected = null, mode = "idle";
let stream = null, workers = [], live = 0, raf = 0, timer = 0, run = 0;
let lastCode = "", finishing = false;
const text = message => { status.textContent = message; };
const show = (node, yes) => { node.hidden = !yes; };

if (role === "send" || role === "receive") {
  show(el("roles"), false); show(el("panel"), true);
  el("roleTitle").textContent = role === "send" ? "Emisor" : "Receptor";
  el("guide").textContent = role === "send"
    ? "Inicia primero la cámara del receptor. Después inicia esta prueba. Al terminar, apunta la cámara del emisor al QR de respuesta del receptor."
    : "Activa la cámara antes de iniciar la prueba del emisor. Mantén todos los QR dentro del encuadre hasta que aparezca el QR de respuesta.";
  start.textContent = role === "send" ? "Iniciar calibración" : "Activar cámara de prueba";
}

const staging = document.createElement("canvas");
// Render modules at integer device-pixel size, with a four-module quiet zone.
function paint(data, lockVersion) {
  const opts = { errorCorrectionLevel: "L", maskPattern: 4 };
  if (lockVersion) opts.version = lockVersion;
  const qr = QRCode.create(data, opts);
  const n = qr.modules.size, margin = 4, dpr = devicePixelRatio || 1;
  const budget = Math.min(innerWidth * .94, innerHeight * .68, 900);
  const scale = Math.max(1, Math.floor(budget * dpr / (n + 2 * margin)));
  const side = (n + 2 * margin) * scale;
  if (canvas.width !== side) { canvas.width = side; canvas.height = side; }
  canvas.style.width = (side / dpr) + "px"; canvas.style.height = (side / dpr) + "px";
  const count=n+2*margin;
  if (staging.width!==count || staging.height!==count) {
    staging.width=count; staging.height=count;
  }
  const small=staging.getContext("2d",{alpha:false});
  const img=small.createImageData(count,count);
  img.data.fill(255);
  for (let y=0;y<n;y++) for(let x=0;x<n;x++) if(qr.modules.get(y,x)) {
    const k=4*((y+margin)*count+x+margin);
    img.data[k]=img.data[k+1]=img.data[k+2]=0;
  }
  small.putImageData(img,0,0);
  const ctx=canvas.getContext("2d",{alpha:false});
  ctx.imageSmoothingEnabled=false;
  ctx.drawImage(staging,0,0,side,side);
  show(canvas,true);
  return qr.version;
}

function stopCamera() {
  run++; cancelAnimationFrame(raf); clearTimeout(timer);
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = null; video.srcObject = null; show(video,false);
  for (const w of workers) w.terminate();
  workers = []; live = 0;
}
function stopAll() {
  stopCamera(); mode = "idle"; show(cancel,false); show(start,true);
  show(scan,false); show(open,false); show(canvas,false);
  finishing = false; lastCode = "";
}
cancel.onclick = () => { stopAll(); text("Prueba cancelada. Puedes comenzar de nuevo."); };

async function camera(onBytes) {
  stopCamera();
  const generation = run;
  if (!navigator.mediaDevices?.getUserMedia) throw Error("Abre esta página mediante HTTPS para usar la cámara.");
  const media = await navigator.mediaDevices.getUserMedia({
    audio:false, video:{facingMode:{ideal:"environment"},width:{ideal:1280},height:{ideal:960},frameRate:{ideal:30}}
  });
  if (generation !== run) { media.getTracks().forEach(t=>t.stop()); return; }
  stream = media; video.srcObject = media; show(video,true); await video.play();
  if (generation !== run) return;
  const grab = document.createElement("canvas");
  const ctx = grab.getContext("2d", {willReadFrequently:true});
  workers = Array.from({length:2}, () => {
    const worker = new Worker(new URL("../../receive/worker.ts", import.meta.url), {type:"module"});
    const state = {busy:false};
    worker.onmessage = e => {
      if (generation !== run) return;
      if (e.data.id === -1) return;
      state.busy = false; live = Math.max(0, live-1);
      if (e.data.bytes) onBytes(new Uint8Array(e.data.bytes));
    };
    worker.onerror = () => {
      state.busy = false; live = Math.max(0,live-1);
      text("Falló un lector QR. Cancela y vuelve a abrir la prueba.");
    };
    worker._state = state;
    return worker;
  });
  let id=0;
  const frame = () => {
    if (generation !== run) return;
    const w=video.videoWidth, h=video.videoHeight;
    const worker = workers.find(x => !x._state.busy);
    if (w && h && worker) {
      if (grab.width!==w || grab.height!==h) { grab.width=w; grab.height=h; }
      ctx.drawImage(video,0,0,w,h);
      const pixels=ctx.getImageData(0,0,w,h);
      worker._state.busy=true; live++;
      worker.postMessage({id:id++,buf:pixels.data.buffer,w,h},[pixels.data.buffer]);
    }
    raf=requestAnimationFrame(frame);
  };
  raf=requestAnimationFrame(frame);
}

function finishReceiver() {
  if (finishing) return;
  finishing=true;
  // Let the last frames already in the decoding workers finish.
  timer=setTimeout(() => {
    const ranking=rank(scores), best=ranking.find(x=>x.eligible);
    stopCamera(); mode="result"; show(cancel,false);
    if (!best || session===null) {
      text("No hubo suficientes lecturas estables. Repite la calibración.");
      show(start,true); return;
    }
    selected=best.index;
    const p=PROFILES[selected];
    text("Mejor combinación medida: " + p.bytes + " bytes y " + p.fps + " FPS. Escanea este QR con el emisor.");
    el("results").textContent=ranking.map(r=>{
      const q=PROFILES[r.index];
      return q.bytes+" B / "+q.fps+" FPS: "+(r.eligible?(r.bps/1024).toFixed(1)+" KB/s":"lectura insuficiente");
    }).join("\n");
    paint(feedback(session,selected));
    show(open,true); show(start,false);
  },700);
}

function receiveBytes(bytes) {
  if (mode!=="receive") return;
  const p=parseProbe(bytes);
  if (p) {
    if (session===null) { session=p.session; scores=createScores(); }
    if (p.session!==session) return;
    record(scores,p);
    text("Midiendo combinación " + (p.index+1) + " de " + PROFILES.length + "…");
    return;
  }
  if (bytes.length<40 && parseEnd(decoder.decode(bytes))===session && session!==null) finishReceiver();
}

function transmit() {
  session=crypto.getRandomValues(new Uint32Array(1))[0];
  mode="transmit"; show(start,false); show(cancel,true); show(scan,false); show(open,false);
  const begin=performance.now(), duration=PROFILES.length*SLOT_MS;
  let index=-1, seq=0, next=0, version=undefined;
  const tick = now => {
    if (mode!=="transmit") return;
    if (document.hidden) {
      stopAll(); text("La pantalla se ocultó y la prueba se detuvo. Repite con esta pestaña visible."); return;
    }
    const elapsed=now-begin;
    if (elapsed>=duration) {
      mode="feedback"; lastCode=endMarker(session); paint(lastCode);
      text("Calibración enviada. Escanea ahora el QR que muestra el receptor.");
      show(scan,true); show(cancel,true); return;
    }
    const i=Math.floor(elapsed/SLOT_MS), local=elapsed-i*SLOT_MS;
    if (i!==index) { index=i; seq=0; next=now; version=undefined; }
    if (now>=next) {
      const p=PROFILES[i];
      version=paint([{data:probe(session,i,local,seq++),mode:"byte"}],version);
      next+=1000/p.fps;
      if (next<now-1000/p.fps) next=now+1000/p.fps;
      text("Combinación "+(i+1)+"/"+PROFILES.length+" · "+p.bytes+" bytes · "+p.fps+" FPS · "+Math.ceil((duration-elapsed)/1000)+" s restantes");
    }
    raf=requestAnimationFrame(tick);
  };
  raf=requestAnimationFrame(tick);
}

function applyTool(which) {
  stopCamera(); cancelAnimationFrame(raf); mode="tool";
  show(el("panel"),false); show(el("tool"),true);
  const frame=el("frame");
  frame.onload=() => {
    try {
      const doc=frame.contentDocument;
      const set=(id,value)=>{ const node=doc?.getElementById(id); if(node) node.value=String(value); };
      if (which==="send") {
        const p=PROFILES[selected ?? 0];
        set("cfg-fps",p.fps); set("cfg-bytes",p.bytes); set("cfg-ecc","L"); set("cfg-size",900);
      } else { set("cfg-width",1280); set("cfg-capfps",30); set("cfg-workers",2); }
    } catch { /* Login or navigation may temporarily be on another origin. */ }
  };
  frame.src=which==="send"?"../../send/":"../../receive/";
  const p=PROFILES[selected ?? 0];
  el("profile").textContent=which==="send"
    ? "Perfil seleccionado: "+p.bytes+" bytes / "+p.fps+" FPS. Selecciona tu archivo en la herramienta habitual. Si inicias sesión y se restablecen los ajustes, compruébalos en Ajustes de envío."
    : "Receptor habitual con 1280, 30 FPS y 2 procesos. Mantén los teléfonos alineados.";
  el("tool").scrollIntoView({block:"start"});
}
open.onclick=()=>applyTool(role);
start.onclick=async()=>{
  try {
    if (role==="send") { transmit(); return; }
    session=null; scores=createScores(); finishing=false; mode="receive";
    show(start,false); show(cancel,true); text("Esperando el primer QR de calibración…");
    await camera(receiveBytes);
  } catch(err) { stopAll(); text("No se pudo activar la prueba: "+(err.message||err)); }
};
scan.onclick=async()=>{
  try {
    mode="scan"; show(scan,false); show(canvas,false);
    text("Apunta al QR de respuesta del receptor.");
    await camera(bytes=>{
      if (mode!=="scan" || bytes.length>60) return;
      const i=parseFeedback(decoder.decode(bytes),session);
      if (i===null) return;
      selected=i; mode="result"; stopCamera();
      const p=PROFILES[i];
      text("Perfil recibido: "+p.bytes+" bytes / "+p.fps+" FPS.");
      show(open,true); show(cancel,false);
      applyTool("send");
    });
  } catch(err) { stopCamera(); mode="feedback"; show(scan,true); show(canvas,true); text("No se pudo activar la cámara: "+(err.message||err)); }
};
window.addEventListener("pagehide",()=>{stopCamera();cancelAnimationFrame(raf);});

