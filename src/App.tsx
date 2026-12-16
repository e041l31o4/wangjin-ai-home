import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { analyzePlanImage, type PlanAnalysis, type PlanLine } from './lib/plan-analyzer';
import { Box, Camera, ChevronDown, CircleHelp, Download, Eye, FileImage, Maximize2, MousePointer2, RotateCcw, Upload, WandSparkles } from 'lucide-react';

type ViewMode = 'dollhouse' | 'walk';
type StyleMode = 'basic' | 'furnished';

function Scene({ view, styleMode, ceiling, planLines, roomWidth, roomDepth, onReady }: { view: ViewMode; styleMode: StyleMode; ceiling: boolean; planLines: PlanLine[]; roomWidth: number; roomDepth: number; onReady?: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const api = useRef<{ camera: THREE.PerspectiveCamera; renderer: THREE.WebGLRenderer; scene: THREE.Scene } | null>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#e8edf2');
    scene.fog = new THREE.Fog('#e8edf2', 22, 48);
    const camera = new THREE.PerspectiveCamera(48, el.clientWidth / Math.max(el.clientHeight, 1), 0.1, 100);
    camera.position.set(roomWidth*1.0, roomWidth*.9, roomDepth*1.2);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(el.clientWidth, el.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    el.appendChild(renderer.domElement);

    scene.add(new THREE.HemisphereLight(0xffffff, 0x9aa7b5, 2.1));
    const sun = new THREE.DirectionalLight(0xffffff, 2.3);
    sun.position.set(7, 13, 8); sun.castShadow = true; scene.add(sun);

    const floorMat = new THREE.MeshStandardMaterial({ color: styleMode === 'furnished' ? '#c7ad8c' : '#d7dfe5', roughness: 0.88 });
    const wallMat = new THREE.MeshStandardMaterial({ color: styleMode === 'furnished' ? '#f0e9df' : '#f8fafc', roughness: 0.92 });
    const floor = new THREE.Mesh(new THREE.BoxGeometry(roomWidth, 0.18, roomDepth), floorMat);
    floor.position.y = -0.09; floor.receiveShadow = true; scene.add(floor);

    const addWall = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallMat);
      mesh.position.set(x, y, z); mesh.castShadow = true; mesh.receiveShadow = true; scene.add(mesh);
    };
    const wallH = 3.1, thick = 0.16;
    addWall(roomWidth, wallH, thick, 0, wallH/2, -roomDepth/2);
    addWall(thick, wallH, roomDepth, -roomWidth/2, wallH/2, 0);
    addWall(thick, wallH, roomDepth, roomWidth/2, wallH/2, 0);
    addWall(roomWidth, wallH, thick, 0, wallH/2, roomDepth/2);
    if (planLines.length) {
      // Convert approved normalized image segments into conceptual 3D partitions.
      for (const line of planLines) {
        if (line.axis === 'horizontal') {
          const length = Math.max(0.25, (line.end - line.start) * roomWidth);
          const x = -roomWidth/2 + ((line.start + line.end) / 2) * roomWidth;
          const z = -roomDepth/2 + line.position * roomDepth;
          addWall(length, wallH, 0.13, x, wallH / 2, z);
        } else {
          const length = Math.max(0.25, (line.end - line.start) * roomDepth);
          const x = -roomWidth/2 + line.position * roomWidth;
          const z = -roomDepth/2 + ((line.start + line.end) / 2) * roomDepth;
          addWall(0.13, wallH, length, x, wallH / 2, z);
        }
      }
    } else {
      // Starter layout when no candidate line has been approved.
      addWall(0.13, wallH, 3.2, -1.25, wallH/2, -2.35);
      addWall(3.1, wallH, 0.13, 1.55, wallH/2, 0.1);
      addWall(0.13, wallH, 2.2, 2.8, wallH/2, 2.9);
    }

    if (styleMode === 'furnished') {
      const furniture = (w:number,h:number,d:number,x:number,y:number,z:number,color:string) => {
        const m = new THREE.Mesh(new THREE.BoxGeometry(w,h,d), new THREE.MeshStandardMaterial({color, roughness:.78}));
        m.position.set(x,y,z); m.castShadow = true; m.receiveShadow = true; scene.add(m);
      };
      furniture(2.5,.42,1.05,-3,.28,-2.5,'#9b8068'); // sofa
      furniture(1.5,.28,.8,-2.8,.14,-1.1,'#d0b99d');
      furniture(2.1,.55,1.7,2.7,.36,-2.6,'#d8c9b4'); // bed
      furniture(1.2,.85,.55,2.9,.43,2.5,'#8b6d52'); // kitchen island
      furniture(1.3,.75,.7,-3.4,.38,2.5,'#b8a18a');
    }

    if (!ceiling) {
      // open-top dollhouse view
    } else {
      const roof = new THREE.Mesh(new THREE.BoxGeometry(roomWidth, .12, roomDepth), new THREE.MeshStandardMaterial({color:'#ffffff', transparent:true, opacity:.18}));
      roof.position.y = wallH + .02; scene.add(roof);
    }

    const target = new THREE.Vector3(0, 1, 0);
    let dragging = false, lastX = 0, lastY = 0, azimuth = Math.PI/4, elevation = .55, distance = Math.max(roomWidth,roomDepth)*1.65;
    const updateCamera = () => {
      if (view === 'walk') {
        camera.position.set(0, 1.65, 2.5);
        camera.lookAt(0, 1.55, -4);
      } else {
        camera.position.set(target.x + Math.sin(azimuth)*distance*Math.cos(elevation), target.y + distance*Math.sin(elevation), target.z + Math.cos(azimuth)*distance*Math.cos(elevation));
        camera.lookAt(target);
      }
    };
    updateCamera();
    const down = (e: PointerEvent) => { dragging = true; lastX=e.clientX; lastY=e.clientY; renderer.domElement.setPointerCapture(e.pointerId); };
    const move = (e: PointerEvent) => {
      if (!dragging || view === 'walk') return;
      azimuth -= (e.clientX-lastX)*.008; elevation = THREE.MathUtils.clamp(elevation+(e.clientY-lastY)*.006,.12,1.35); lastX=e.clientX; lastY=e.clientY; updateCamera();
    };
    const up = () => { dragging=false; };
    const wheel = (e: WheelEvent) => { if(view==='dollhouse'){distance=THREE.MathUtils.clamp(distance+e.deltaY*.012,Math.max(roomWidth,roomDepth)*.75,Math.max(roomWidth,roomDepth)*3.2);updateCamera();} };
    renderer.domElement.addEventListener('pointerdown',down); renderer.domElement.addEventListener('pointermove',move); renderer.domElement.addEventListener('pointerup',up); renderer.domElement.addEventListener('pointercancel',up); renderer.domElement.addEventListener('wheel',wheel);
    const keys = (e: KeyboardEvent) => {
      if (view !== 'walk') return;
      const step=.35; const forward = new THREE.Vector3(); camera.getWorldDirection(forward); forward.y=0; forward.normalize();
      const side = new THREE.Vector3().crossVectors(forward,camera.up).normalize();
      if(e.key.toLowerCase()==='w'||e.key==='ArrowUp') camera.position.addScaledVector(forward,step);
      if(e.key.toLowerCase()==='s'||e.key==='ArrowDown') camera.position.addScaledVector(forward,-step);
      if(e.key.toLowerCase()==='a'||e.key==='ArrowLeft') camera.position.addScaledVector(side,step);
      if(e.key.toLowerCase()==='d'||e.key==='ArrowRight') camera.position.addScaledVector(side,-step);
      camera.position.x=THREE.MathUtils.clamp(camera.position.x,-roomWidth/2+.35,roomWidth/2-.35); camera.position.z=THREE.MathUtils.clamp(camera.position.z,-roomDepth/2+.35,roomDepth/2-.35);
    };
    window.addEventListener('keydown',keys);
    const resize = () => { if(!el) return; camera.aspect=el.clientWidth/Math.max(el.clientHeight,1); camera.updateProjectionMatrix(); renderer.setSize(el.clientWidth,el.clientHeight); };
    const observer = new ResizeObserver(resize); observer.observe(el);
    let raf=0; const animate=()=>{raf=requestAnimationFrame(animate);renderer.render(scene,camera);}; animate();
    api.current={camera,renderer,scene}; onReady?.();
    return () => { cancelAnimationFrame(raf); observer.disconnect(); window.removeEventListener('keydown',keys); renderer.domElement.removeEventListener('pointerdown',down); renderer.domElement.removeEventListener('pointermove',move); renderer.domElement.removeEventListener('pointerup',up); renderer.domElement.removeEventListener('pointercancel',up); renderer.domElement.removeEventListener('wheel',wheel); renderer.dispose(); scene.traverse(o=>{if(o instanceof THREE.Mesh){o.geometry.dispose(); const m=o.material; if(Array.isArray(m))m.forEach(x=>x.dispose());else m.dispose();}}); if(el.contains(renderer.domElement))el.removeChild(renderer.domElement); };
  }, [view, styleMode, ceiling, planLines, roomWidth, roomDepth, onReady]);

  return <div className="scene-host" ref={host} />;
}

export default function App() {
  const [imageUrl,setImageUrl]=useState('');
  const [fileName,setFileName]=useState('');
  const [view,setView]=useState<ViewMode>('dollhouse');
  const [styleMode,setStyleMode]=useState<StyleMode>('basic');
  const [ceiling,setCeiling]=useState(false);
  const [projectName,setProjectName]=useState('我的第一個 3D 空間');
  const [notice,setNotice]=useState('上傳家配圖後，即可開始建立空間。');
  const [analysis,setAnalysis]=useState<PlanAnalysis|null>(null);
  const [analyzing,setAnalyzing]=useState(false);
  const [approvedLineIndexes,setApprovedLineIndexes]=useState<number[]>([]);
  const [roomWidth,setRoomWidth]=useState(10);
  const [roomDepth,setRoomDepth]=useState(8);
  const fileRef=useRef<HTMLInputElement>(null);

  const upload=(file?:File)=>{
    if(!file)return;
    if(!file.type.startsWith('image/')){setNotice('請選擇 JPG、PNG 或 WebP 圖片。');return;}
    if(file.size>15*1024*1024){setNotice('圖片請小於 15 MB。');return;}
    const url=URL.createObjectURL(file); setImageUrl(old=>{if(old)URL.revokeObjectURL(old);return url;}); setFileName(file.name); setAnalysis(null); setApprovedLineIndexes([]); setAnalyzing(true); setNotice('家配圖已載入，正在本機分析線條…');
    const image = new Image();
    image.onload = () => {
      try {
        const result = analyzePlanImage(image);
        setAnalysis(result);
        setApprovedLineIndexes(result.lines.map((_, index) => index));
        setNotice('本機分析完成：找到 ' + result.lines.length + ' 組線條候選。3D 牆體仍需下一階段校正後才會依圖生成。');
      } catch {
        setNotice('圖片已載入，但線條分析失敗；請嘗試較清晰的圖片。');
      } finally { setAnalyzing(false); }
    };
    image.onerror = () => { setAnalyzing(false); setNotice('圖片讀取失敗，請重新上傳。'); };
    image.src = url;
  };
  useEffect(()=>()=>{if(imageUrl)URL.revokeObjectURL(imageUrl);},[imageUrl]);

  const exportProject=()=>{
    const data={app:'WANGJIN AI HOME',version:'0.2.0',projectName,fileName,styleMode,view,ceiling,roomDimensionsMeters:{width:roomWidth,depth:roomDepth,height:3.1},sourceImageSize:analysis?{width:analysis.width,height:analysis.height}:null,approvedWallLines:analysis?analysis.lines.filter((_,index)=>approvedLineIndexes.includes(index)):[],disclaimer:'概念牆體由影像線段候選投影，非施工圖或精準掃描重建。'};
    const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'});
    const url=URL.createObjectURL(blob); const a=document.createElement('a');a.href=url;a.download='wangjin-home-project.json';a.click();URL.revokeObjectURL(url);
    setNotice('專案設定 JSON 已匯出。');
  };

  return <main className="app-shell">
    <header className="topbar">
      <a className="brand" href="#"><span className="brand-mark">W</span><span>WANGJIN <b>AI HOME</b><small>SPATIAL DESIGN STUDIO</small></span></a>
      <div className="top-actions"><span className="free-pill"><i/> FREE BROWSER MODE</span><button className="outline-btn" onClick={exportProject}><Download size={16}/> 匯出專案</button></div>
    </header>
    <section className="workspace">
      <aside className="sidebar">
        <div className="side-heading"><div><span className="eyebrow">WORKSPACE</span><h1>空間工作室</h1></div><button className="icon-btn" title="說明"><CircleHelp size={18}/></button></div>
        <label className="field-label">專案名稱</label><input className="project-input" value={projectName} onChange={e=>setProjectName(e.target.value)}/>
        <div className="section-title">01 / 匯入家配圖</div>
        <button className="upload-zone" onClick={()=>fileRef.current?.click()}>
          {imageUrl?<span className="plan-preview"><img src={imageUrl} alt="已上傳家配圖"/>{analysis&&<svg className="plan-lines" viewBox="0 0 1000 1000" preserveAspectRatio="none">{analysis.lines.map((line,i)=>line.axis==='horizontal'?<line key={i} x1={line.start*1000} x2={line.end*1000} y1={line.position*1000} y2={line.position*1000}/>:<line key={i} y1={line.start*1000} y2={line.end*1000} x1={line.position*1000} x2={line.position*1000}/>)}</svg>}</span>:<><span className="upload-icon"><FileImage size={23}/></span><b>上傳家配圖</b><small>JPG、PNG、WebP · 最大 15 MB</small><span className="upload-cta"><Upload size={15}/> 選擇檔案</span></>}
        </button>
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={e=>upload(e.target.files?.[0])}/>
        {fileName&&<div className="file-meta"><FileImage size={14}/><span>{fileName}</span></div>}
        {analyzing&&<div className="analysis-card"><span className="analysis-pulse"/> 正在本機掃描平面圖線條…</div>}
        {analysis&&<div className="analysis-card">
          <div className="analysis-head"><b>本機圖面分析</b><span className={'confidence confidence-'+analysis.confidence}>{analysis.confidence==='high'?'線條較明顯':analysis.confidence==='medium'?'部分可辨識':'辨識度偏低'}</span></div>
          <div className="analysis-stats"><span><b>{analysis.lines.length}</b> 組候選線</span><span>{analysis.width} × {analysis.height} px</span></div>
          <p>{analysis.note}</p>
          <small>此為瀏覽器端影像處理，不呼叫付費 AI。候選線不等於已確認的牆體。</small>
        </div>}
        {analysis&&<div className="line-editor">
          <div className="line-editor-head"><b>04 / 牆線採用設定</b><span>{approvedLineIndexes.length} / {analysis.lines.length} 已採用</span></div>
          <div className="line-actions"><button onClick={()=>setApprovedLineIndexes(analysis.lines.map((_,index)=>index))}>全選</button><button onClick={()=>setApprovedLineIndexes([])}>全部取消</button></div>
          <p>勾選的線段會投影成 3D 概念牆體；可取消勾選排除誤判。</p>
          <div className="line-list">{analysis.lines.map((line,index)=><label className="line-item" key={index}>
            <input type="checkbox" checked={approvedLineIndexes.includes(index)} onChange={e=>setApprovedLineIndexes(current=>e.target.checked?[...current,index]:current.filter(value=>value!==index))}/>
            <span className={line.axis==='horizontal'?'axis-tag axis-h':'axis-tag axis-v'}>{line.axis==='horizontal'?'橫':'直'}</span>
            <span>線段 {index+1}</span><small>{Math.round(line.start*100)}–{Math.round(line.end*100)}%</small>
          </label>)}</div>
        </div>}
        <div className="section-title">02 / 尺寸校正（公尺）</div>
        <div className="dimension-panel">
          <label>空間寬度<input type="number" min="2" max="40" step="0.1" value={roomWidth} onChange={e=>setRoomWidth(Math.min(40,Math.max(2,Number(e.target.value)||2)))}/></label>
          <label>空間深度<input type="number" min="2" max="40" step="0.1" value={roomDepth} onChange={e=>setRoomDepth(Math.min(40,Math.max(2,Number(e.target.value)||2)))}/></label>
          <small>依現場或圖面標註輸入整體空間估計尺寸；調整後會同步改變 3D 比例。預設值只是起始參考。</small>
        </div>
        <div className="section-title">03 / 視覺風格</div>
        <div className="style-options">
          <button className={styleMode==='basic'?'style-card active':'style-card'} onClick={()=>setStyleMode('basic')}><span className="style-preview basic-preview"><i/></span><b>基本 3D</b><small>清晰結構模型</small></button>
          <button className={styleMode==='furnished'?'style-card active':'style-card'} onClick={()=>setStyleMode('furnished')}><span className="style-preview furnished-preview"><i/></span><b>情境家具</b><small>家具配置示意</small></button>
        </div>
        <div className="section-title">04 / 空間檢視</div>
        <div className="toggle-row"><span>顯示天花板</span><button className={ceiling?'switch on':'switch'} onClick={()=>setCeiling(v=>!v)} aria-label="切換天花板"><i/></button></div>
        <div className="sidebar-note"><WandSparkles size={16}/><span>目前使用瀏覽器端即時 3D，不需付費 AI API。目前可調整整體寬深比例；門窗與牆體精確尺寸仍需後續校正。</span></div>
      </aside>
      <section className="viewer-column">
        <div className="viewer-toolbar">
          <div className="view-tabs"><button className={view==='dollhouse'?'selected':''} onClick={()=>setView('dollhouse')}><Box size={16}/> 立體模型</button><button className={view==='walk'?'selected':''} onClick={()=>setView('walk')}><Eye size={16}/> 室內漫遊</button></div>
          <button className="icon-btn" title="重設視角" onClick={()=>setView('dollhouse')}><RotateCcw size={17}/></button>
        </div>
        <div className="viewer">
          <Scene view={view} styleMode={styleMode} ceiling={ceiling} planLines={analysis?analysis.lines.filter((_,index)=>approvedLineIndexes.includes(index)):[]} roomWidth={roomWidth} roomDepth={roomDepth}/>
          <div className="viewer-label"><span className="live-dot"/> 3D 即時預覽 <span className="draft-tag">概念示意</span></div>
          <div className="viewer-hint">{view==='dollhouse'?<><MousePointer2 size={14}/> 拖曳旋轉視角 · 滾輪縮放</>:<>W A S D / 方向鍵移動 · 目前為漫遊示範</>}</div>
          <button className="fullscreen-btn" onClick={()=>document.querySelector('.viewer')?.requestFullscreen?.()} title="全螢幕"><Maximize2 size={17}/></button>
          {!imageUrl&&<div className="empty-overlay"><div className="empty-symbol"><Camera size={30}/></div><b>你的空間，從一張家配圖開始</b><p>先上傳平面配置圖，建立你的第一個 3D 空間。</p><button onClick={()=>fileRef.current?.click()}><Upload size={16}/> 上傳家配圖</button></div>}
        </div>
        <div className="bottom-info"><span><i className="info-dot"/> {notice}</span><span className="model-status">MODEL 0.1.0 · LOCAL RENDER</span></div>
        <div className="disclaimer">※ 已採用線段會依圖片相對位置投影成概念牆體；目前尚未辨識真實比例、門窗、牆厚及結構，請勿作為施工依據。</div>
      </section>
    </section>
    <footer><span>© 2026 WANGJIN AI HOME</span><span>BUILT FOR SPATIAL STORYTELLING</span></footer>
  </main>;
}
