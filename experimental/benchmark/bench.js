import QRCode from "qrcode";
import { rasterizeQr } from "../../shared/qr-raster";
import { DecodeWorkerPool } from "../../shared/worker-pool";
import { createDecodeWorker } from "../../receive/worker-factory";
import { captureRegion } from "../../receive/fast-region";
import { probe, parseProbe, PROFILES } from "../auto/tuning.mjs";

const el=id=>document.getElementById(id);
const qr=el("qr"), video=el("video"), status=el("status");
const send=el("send"), stopSend=el("stopSend"), receive=el("receive"), stopReceive=el("stopReceive");
const staging=document.createElement("canvas");
// Small diagnostic pattern for checking optical acquisition.
function smallProbe(session,seq){
  const b=new Uint8Array(256),v=new DataView(b.buffer);
  b.set([90,84,66,49]);v.setUint32(4,session);v.setUint32(8,seq);
  let x=(seq^session^0x9e3779b9)>>>0;
  for(let i=12;i<b.length;i++){x^=x<<13;x^=x>>>17;x^=x<<5;b[i]=x&255;}
  return b;
}
function readSmall(b){
  if(b.length!==256||b[0]!==90||b[1]!==84||b[2]!==66||b[3]!==49)return null;
  const v=new DataView(b.buffer,b.byteOffset,b.byteLength);
  return {session:v.getUint32(4),seq:v.getUint32(8),index:"small"};
}
let sending=false, sendRAF=0, sequence=0, session=0;
function stopSender(){sending=false;cancelAnimationFrame(sendRAF);qr.hidden=true;send.hidden=false;stopSend.hidden=true;el("profile").disabled=false;}
send.onclick=()=>{
  const small=el("profile").value==="small";
  const index=small?0:Number(el("profile").value), fps=small?10:PROFILES[index].fps;
  session=crypto.getRandomValues(new Uint32Array(1))[0];sequence=0;
  let next=0,version,begin=performance.now();sending=true;send.hidden=true;stopSend.hidden=false;el("profile").disabled=true;qr.hidden=false;
  const tick=now=>{
    if(!sending)return;
    if(now>=next){
      const elapsed=Math.floor(now-begin)%60000;
      const data=small?smallProbe(session,sequence++):probe(session,index,elapsed,sequence++);
      const code=QRCode.create([{data,mode:"byte"}],{errorCorrectionLevel:"L",maskPattern:4,...(version?{version}:{})});
      version=code.version;
      const raster=rasterizeQr(code.modules.size,code.modules.data,4);
      if(staging.width!==raster.size||staging.height!==raster.size){staging.width=raster.size;staging.height=raster.size;}
      staging.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(raster.pixels.buffer),raster.size,raster.size),0,0);
      const dpr=devicePixelRatio||1, scale=Math.max(1,Math.floor(Math.min(innerWidth*.85,650)*dpr/raster.size));
      const size=raster.size*scale;
      if(qr.width!==size){qr.width=size;qr.height=size;qr.style.width=(size/dpr)+"px";}
      const ctx=qr.getContext("2d",{alpha:false});ctx.imageSmoothingEnabled=false;ctx.drawImage(staging,0,0,size,size);
      next=now+1000/fps;
    }
    sendRAF=requestAnimationFrame(tick);
  };
  sendRAF=requestAnimationFrame(tick);
};
stopSend.onclick=stopSender;

let stream=null, running=false, generation=0, raf=0, timeout=0, start=0, lastValid=0, frame=0, mode="fast", activeSession=null;
let seen=new Set(), bytes=0, endTimer=0;
const full=document.createElement("canvas"), center=document.createElement("canvas");
let cameraInfo="";
const pool=new DecodeWorkerPool(()=>{
  const worker=createDecodeWorker();
  worker.addEventListener("error",()=>{if(running)finish(false,"worker");});
  return worker;
},raw=>{
  if(!running)return;
  const p=parseProbe(raw)||readSmall(raw);
  if(!p)return;
  const now=performance.now();
  if(activeSession===null){activeSession=p.session;start=now;clearTimeout(timeout);endTimer=setTimeout(()=>finish(true),20000);}
  if(p.session!==activeSession)return;
  lastValid=now;
  const key=p.index+":"+p.seq;
  if(!seen.has(key)){seen.add(key);bytes+=raw.length-(p.index==="small"?12:15);}
  status.textContent="Midiendo · "+((now-start)/1000).toFixed(1)+" / 20 s · "+(bytes/1024/Math.max(.1,(now-start)/1000)).toFixed(1)+" KB/s · "+seen.size+" QR nuevos";
});
function finish(completed,reason="manual"){
  running=false;generation++;cancelAnimationFrame(raf);clearTimeout(timeout);clearTimeout(endTimer);
  stream?.getTracks().forEach(t=>t.stop());stream=null;video.srcObject=null;video.hidden=true;pool.resize(0);
  receive.hidden=false;stopReceive.hidden=true;el("mode").disabled=false;
  if(completed)status.textContent="Resultado · "+(mode==="fast"?"zona central":"imagen completa")+"\n"+(bytes/1024/20).toFixed(1)+" KB/s · "+seen.size+" QR nuevos en 20 s. Guarda esta cifra y repite con el otro modo.";
  else if(reason==="worker")status.textContent="El lector QR no pudo iniciarse. Recarga la página y comprueba la conexión.";
  else if(reason==="timeout")status.textContent="Sin lectura válida tras 45 s. Imágenes enviadas al lector: "+frame+". Cámara: "+(cameraInfo||"sin datos")+". Comprueba que el QR se anime y quede completo en la vista de cámara.";
  else status.textContent="Prueba detenida.";
}
receive.onclick=async()=>{
  receive.disabled=true;
  if(!navigator.mediaDevices?.getUserMedia){status.textContent="La cámara requiere HTTPS.";receive.disabled=false;return;}
  try{
    stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:"environment",width:{ideal:1280},height:{ideal:960},frameRate:{ideal:30}}});
    video.srcObject=stream;video.hidden=false;await video.play();
    const settings=stream.getVideoTracks()[0]?.getSettings();
    cameraInfo=settings ? (settings.width||"?")+"×"+(settings.height||"?")+" / "+(settings.frameRate||"?")+" FPS" : "";
    mode=el("mode").value;el("mode").disabled=true;receive.hidden=true;stopReceive.hidden=false;
    running=true;activeSession=null;seen=new Set();bytes=0;frame=0;lastValid=0;start=0;pool.resize(2);
    status.textContent="Buscando el QR del Motorola…";
    timeout=setTimeout(()=>finish(false,"timeout"),45000);
    const gen=++generation;
    const tick=()=>{
      if(!running||gen!==generation)return;
      const w=video.videoWidth,h=video.videoHeight;
      if(w&&h&&pool.busyCount<pool.size){
        const region=mode==="full"?{x:0,y:0,width:w,height:h,full:true}:captureRegion(w,h,frame,performance.now()-lastValid);
        const grab=region.full?full:center;
        if(grab.width!==region.width||grab.height!==region.height){grab.width=region.width;grab.height=region.height;}
        const ctx=grab.getContext("2d",{willReadFrequently:true});
        ctx.drawImage(video,region.x,region.y,region.width,region.height,0,0,region.width,region.height);
        const img=ctx.getImageData(0,0,region.width,region.height);
        pool.submit({id:frame++,buf:img.data.buffer,w:region.width,h:region.height},[img.data.buffer]);
      }
      if(video.requestVideoFrameCallback)video.requestVideoFrameCallback(tick);else raf=requestAnimationFrame(tick);
    };
    if(video.requestVideoFrameCallback)video.requestVideoFrameCallback(tick);else raf=requestAnimationFrame(tick);
  }catch(err){finish(false);status.textContent="No se pudo activar la cámara. Revisa el permiso de Chrome. "+(err.message||"");}
  finally{receive.disabled=false;}
};
stopReceive.onclick=()=>finish(false);
window.addEventListener("pagehide",()=>{stopSender();if(running)finish(false);});
