/**
 * Isolated GeoGebra iframe HTML generator, bidirectional postMessage RPC protocol,
 * and strict viewer-origin security policy.
 */

/** @param {Record<string, any> | null} config @param {string} token */
export function geogebraFrame(config, token) {
  const safe = config ? JSON.stringify(config).replace(/</g, '\\u003c') : 'null';
  const rawScript = `
let c=${safe},token=${JSON.stringify(token)},parentOrigin='*',ready=false,apiRef=null,lastW=0,lastH=0,tweenId=0,stateTimer=null,initialXml=null;
const statusEl=()=>document.getElementById('status');
const post=(msg)=>{try{parent.postMessage({...msg,token},parentOrigin);}catch{}};
window.notify=(status,extra)=>{const el=statusEl();if(el)el.textContent=status==='ready'?'':(c&&c.lang==='en'?'GeoGebra failed to load; formula text and source code remain available.':'بارگذاری GeoGebra ناموفق بود؛ متن و کد اصلی در دسترس است.');post({type:'garden:geogebra',status,...(extra||{})});};
const applyTheme=(mode)=>{if(document.documentElement?.setAttribute)document.documentElement.setAttribute('data-canvas-theme',mode||'light');if(apiRef&&typeof apiRef.setColor==='function'&&c?.transparentGraphics){try{apiRef.setColor('',0,0,0);}catch{}}};
const applyCoord=(api,b,eq,w,h)=>{if(!api||!Array.isArray(b)||b.length!==4||typeof api.setCoordSystem!=='function')return;let x0=b[0],x1=b[1],y0=b[2],y1=b[3];if(eq&&w>0&&h>0){const dx=x1-x0,dy=y1-y0,tr=w/h;if(dx>0&&dy>0){const cr=dx/dy;if(cr<tr){const cx=(x0+x1)/2,nd=(dy*tr)/2;x0=cx-nd;x1=cx+nd;}else if(cr>tr){const cy=(y0+y1)/2,nd=(dx/tr)/2;y0=cy-nd;y1=cy+nd;}}}api.setCoordSystem(x0,x1,y0,y1);};
const hideManagedSliders=(api)=>{if(!api||!Array.isArray(c?.controls)||c?.showCanvasSliders===true||typeof api.setVisible!=='function')return;for(const ctrl of c.controls){if(!ctrl?.name)continue;try{if(typeof api.exists==='function'&&!api.exists(ctrl.name))continue;if(typeof api.getObjectType!=='function'||api.getObjectType(ctrl.name)==='numeric')api.setVisible(ctrl.name,false);}catch{}}};
const readWatchedState=()=>{if(!apiRef)return {};const out={};const names=new Set([...(Array.isArray(c?.watch)?c.watch:[]),...(Array.isArray(c?.controls)?c.controls.map(x=>x.name):[])]);for(const name of names){try{if(typeof apiRef.exists==='function'&&!apiRef.exists(name))continue;if(typeof apiRef.getValue==='function'){const v=apiRef.getValue(name);if(typeof v==='number'&&Number.isFinite(v))out[name]=v;}}catch{}}return out;};
const scheduleStatePush=()=>{if(!apiRef)return;if(stateTimer)return;stateTimer=setTimeout(()=>{stateTimer=null;post({type:'garden:geogebra:state',values:readWatchedState()});},60);};
const SCRIPT_CMD_RE=/^(?:Set[A-Z][A-Za-z]*|Show[A-Z][A-Za-z]*|ZoomIn|ZoomOut|Pan|CenterView|StartAnimation|UpdateConstruction|SelectObjects|Rename|Delete|CopyFreeObject|RunClickScript|RunUpdateScript|PlaySound|Repeat)\\s*\\(/;
const OBJ_SCRIPT_RE=/^(?:SetValue|SetColor|SetLineThickness|SetLineStyle|SetPointSize|SetPointStyle|SetFilling|SetConditionToShowObject|SetCaption|SetVisibleInView|SetFixed|SetLabelMode|SetCoords|SetDynamicColor|SetLayer|ShowLabel)\\s*\\(\\s*([a-zA-Z_][a-zA-Z0-9_]*)\\s*,/;
const ASSIGN_LHS_RE=/^\\s*([a-zA-Z_][a-zA-Z0-9_]*)\\s*(?:\\([^)]*\\))?\\s*=/;
const runCmd=(api,cmd)=>{const s=String(cmd||'').trim();if(!s)return true;if(typeof api.evalCommand!=='function')return true;let ok;try{ok=api.evalCommand(s);}catch{return false;}if(SCRIPT_CMD_RE.test(s)){const om=OBJ_SCRIPT_RE.exec(s);if(om&&typeof api.exists==='function')return Boolean(api.exists(om[1]));return true;}if(ok===false)return false;const am=ASSIGN_LHS_RE.exec(s);if(am&&typeof api.exists==='function'&&!api.exists(am[1]))return false;return true;};
const applyValues=(vals)=>{if(!apiRef||!vals)return;for(const [k,v] of Object.entries(vals)){if(!/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(k))continue;const num=typeof v==='boolean'?(v?1:0):Number(v);if(Number.isFinite(num)&&typeof apiRef.setValue==='function'){apiRef.setValue(k,num);}else if(typeof apiRef.evalCommand==='function'){apiRef.evalCommand(k+' = '+String(v));}}};
const tweenValues=(targets,durationMs)=>{if(!apiRef||!targets)return;if(tweenId){(typeof cancelAnimationFrame!=='undefined'?cancelAnimationFrame:clearTimeout)(tweenId);tweenId=0;}const discrete=new Set((c?.controls||[]).filter(x=>x.type==='segmented'||x.type==='toggle'||(typeof x.step==='number'&&x.step>=1)).map(x=>x.name));const entries=[];for(const [k,v] of Object.entries(targets)){if(discrete.has(k)){applyValues({[k]:v});continue;}const to=typeof v==='boolean'?(v?1:0):Number(v);const cur=typeof apiRef.getValue==='function'?apiRef.getValue(k):NaN;if(Number.isFinite(to)&&Number.isFinite(cur)&&Math.abs(to-cur)>1e-9&&(durationMs||0)>16){entries.push([k,cur,to]);}else{applyValues({[k]:v});}}if(!entries.length){scheduleStatePush();return;}const start=Date.now(),dur=Math.min(1200,Math.max(80,durationMs||320));const raf=typeof requestAnimationFrame!=='undefined'?requestAnimationFrame:(fn)=>setTimeout(fn,16);const tick=()=>{const t=Math.min(1,(Date.now()-start)/dur);const ease=t<0.5?4*t*t*t:1-Math.pow(-2*t+2,3)/2;const frameVals={};for(const [k,from,to] of entries)frameVals[k]=from+(to-from)*ease;applyValues(frameVals);if(t<1){tweenId=raf(tick);}else{tweenId=0;scheduleStatePush();}};tweenId=raf(tick);};
const handleRpc=async (req)=>{const {reqId,action,payload}=req;if(!apiRef&&action!=='ping'){post({type:'garden:geogebra:rpc:res',reqId,ok:false,error:'not_ready'});return;}try{let data=null;if(action==='setValues'){applyValues(payload?.values);scheduleStatePush();}else if(action==='tween'){tweenValues(payload?.values,payload?.durationMs);}else if(action==='reset'){if(initialXml&&typeof apiRef.setXML==='function'){apiRef.setXML(initialXml);}else if(typeof apiRef.reset==='function'){apiRef.reset();}else{const failed=[];for(const cmd of (c?.commands||[])){if(!runCmd(apiRef,cmd))failed.push(cmd);}hideManagedSliders(apiRef);data={failedCommands:failed};}applyCoord(apiRef,c?.bounds,c?.equalAxes,lastW,lastH);scheduleStatePush();}else if(action==='setCoord'){applyCoord(apiRef,payload?.bounds,c?.equalAxes,lastW,lastH);}else if(action==='setAlgebra'){const show=Boolean(payload?.show);if(typeof apiRef.setPerspective==='function')apiRef.setPerspective(show?'AG':'G');}else if(action==='setTheme'){applyTheme(payload?.theme);}else if(action==='exportPng'){data=typeof apiRef.getPNGBase64==='function'?apiRef.getPNGBase64(2,false,300):null;}else if(action==='exportSvg'){data=await new Promise((res)=>{if(typeof apiRef.exportSVG!=='function')return res(null);try{apiRef.exportSVG((svg)=>res(svg));}catch{res(null);}});}else if(action==='getState'){data={values:readWatchedState()};}else if(action==='getXml'){data=typeof apiRef.getXML==='function'?apiRef.getXML():null;}else if(action==='setXml'){if(typeof payload?.xml==='string'&&typeof apiRef.setXML==='function')apiRef.setXML(payload.xml);scheduleStatePush();}else if(action==='evalPatch'){const failed=[];for(const cmd of (payload?.commands||[])){if(!runCmd(apiRef,cmd))failed.push(cmd);}hideManagedSliders(apiRef);data={failedCommands:failed};scheduleStatePush();}post({type:'garden:geogebra:rpc:res',reqId,ok:true,data});}catch(err){post({type:'garden:geogebra:rpc:res',reqId,ok:false,error:String(err&&err.message||err)});}};
window.addEventListener('message',event=>{if(event.source!==parent)return;if(event.data?.type==='garden:geogebra:init'){if(c)return;c=event.data.config;token=event.data.token;parentOrigin=event.origin;if(typeof GGBApplet!=='undefined')boot();}else if(event.data?.type==='garden:geogebra:rpc'&&event.data?.token===token){void handleRpc(event.data);}});
window.boot=()=>{if(!c||typeof GGBApplet==='undefined')return;try{const vw=window.innerWidth||c.width;const vh=window.innerHeight||c.height;lastW=vw;lastH=vh;const compact=vw>0&&vw<540;applyTheme(c.themeMode||'light');const app=new GGBApplet({...c,width:vw,height:vh,preventFocus:true,disableAutoScale:true,playButton:false,showResetIcon:false,showZoomButtons:c.showZoomButtons??false,perspective:c.perspective ?? (!c.materialId && !c.ggbBase64 && ['graphing','classic'].includes(c.appName) ? (compact ? 'G' : 'AG') : undefined),material_id:c.materialId,showAlgebraInput:c.showAlgebraInput ?? !compact,showToolBar:c.showToolBar ?? !compact,showMenuBar:c.showMenuBar ?? false,enableFileFeatures:false,disableJavaScript:true,useBrowserForJS:false,appletOnLoad(api){apiRef=api;if(typeof api.setErrorDialogsActive==='function'){try{api.setErrorDialogsActive(false);}catch{}}if(c.showAlgebraInput===false&&!c.perspective&&!['3d','evaluator','scientific','notes'].includes(c.appName)&&typeof api.setPerspective==='function'){try{api.setPerspective('G');}catch{}}const applySize=()=>{const nw=window.innerWidth||c.width;const nh=window.innerHeight||c.height;if(nw===lastW&&nh===lastH)return;lastW=nw;lastH=nh;if(typeof api.setSize==='function')api.setSize(nw,nh);applyCoord(api,c.bounds,c.equalAxes,nw,nh);};window.addEventListener('resize',applySize);if(typeof ResizeObserver!=='undefined'&&document.documentElement){try{new ResizeObserver(applySize).observe(document.documentElement);}catch{}}const failedCommands=[];for(const command of (c.commands||[])){if(!runCmd(api,command))failedCommands.push(command);}hideManagedSliders(api);applyCoord(api,c.bounds,c.equalAxes,lastW,lastH);if(!c.materialId&&!c.ggbBase64&&typeof api.getXML==='function'){try{initialXml=api.getXML();}catch{}}if(c.initialState)applyValues(c.initialState);if(typeof api.registerObjectUpdateListener==='function'){const names=new Set([...(Array.isArray(c?.watch)?c.watch:[]),...(Array.isArray(c?.controls)?c.controls.map(x=>x.name):[])]);for(const name of names){try{api.registerObjectUpdateListener(name,()=>scheduleStatePush());}catch{}}}ready=true;notify('ready',{failedCommands,values:readWatchedState()});}});if(c.codebase&&typeof app.setHTML5Codebase==='function'){try{app.setHTML5Codebase(c.codebase,true);}catch{}}app.inject('plot');}catch{notify('failed');}};
setTimeout(()=>{if(!ready)notify('failed');},60000);
`.trim();

  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent}#plot{width:100%;height:100%;transition:filter 160ms ease}html[data-canvas-theme="dark"] #plot{filter:invert(0.9) hue-rotate(180deg)}html[data-canvas-theme="sepia"] #plot{filter:sepia(0.26) contrast(0.98)}#status{font:14px system-ui;direction:rtl;padding:8px 12px}#status:empty{display:none}</style><div id="plot"></div><p id="status">در حال بارگذاری…</p><script>${rawScript}</script><script crossorigin="anonymous" async src="/deployggb.js" onerror="this.onerror=null;this.src='https://www.geogebra.org/apps/deployggb.js'" onload="boot()"></script>`;
}

/**
 * Determine viewer origin with strict hostname isolation.
 * @param {string} main
 * @param {string} configured
 * @returns {string}
 */
export function viewerOrigin(main, configured = '') {
  const parent = new URL(main);
  const local = ['127.0.0.1', 'localhost'].includes(parent.hostname);
  const viewer = new URL(
    configured ||
      (local
        ? `${parent.protocol}//${parent.hostname === 'localhost' ? '127.0.0.1' : 'localhost'}:${parent.port || '4321'}`
        : (() => {
            throw new Error('GeoGebra viewer origin is required');
          })()),
  );
  if (
    viewer.hostname === parent.hostname ||
    viewer.username ||
    viewer.password ||
    (!local && viewer.protocol !== 'https:') ||
    !['https:', 'http:'].includes(viewer.protocol)
  ) {
    throw new Error('Viewer must have a separate hostname');
  }
  return viewer.origin;
}

/**
 * Return full iframe security policy: avoids silently enabling allow-same-origin
 * on the cookie-bearing parent domain when PUBLIC_GEOGEBRA_VIEWER_ORIGIN is unset in production.
 * @param {string} main
 * @param {string} [configured]
 * @returns {{ origin: string, isolated: boolean, sandboxTokens: string[] }}
 */
export function resolveViewerPolicy(main, configured = '') {
  try {
    const isolatedOrigin = viewerOrigin(main, configured);
    return {
      origin: isolatedOrigin,
      isolated: true,
      sandboxTokens: ['allow-scripts', 'allow-same-origin'],
    };
  } catch {
    const parent = new URL(main);
    return {
      origin: parent.origin,
      isolated: false,
      sandboxTokens: ['allow-scripts'],
    };
  }
}

/** @param {string} str @param {number} seed */
function fnv1a(str, seed) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const _frameTemplate = geogebraFrame(null, '');
/** Deterministic 12-hex-char version hash of the iframe HTML/script bundle for cache busting. */
export const GEOGEBRA_FRAME_VERSION = `${fnv1a(_frameTemplate, 0x811c9dc5)}${fnv1a(_frameTemplate, 0x9e3779b1)}`.slice(0, 12);
