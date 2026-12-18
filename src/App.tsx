import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { analyzePlanImage, type PlanAnalysis, type PlanLine, type PlanWallSegment, type PlanOpeningCandidate } from './lib/plan-analyzer';
import { analyzePlanImageDfine } from './lib/dfine-browser';
import { Box, Camera, ChevronDown, CircleHelp, Download, Eye, FileImage, FileUp, Maximize2, MousePointer2, RotateCcw, Upload, WandSparkles } from 'lucide-react';

type ViewMode = 'dollhouse' | 'walk';
type StyleMode = 'basic' | 'furnished';
type SurfaceMode = 'oak' | 'light' | 'stone';
type LightingMode = 'day' | 'evening' | 'night';
type RoomType='living'|'bedroom'|'dining'|'kitchen'|'bathroom'|'study'|'other';
type RoomZone = { id:string; name:string; x:number; z:number; width:number; depth:number; polygon?:{x:number;z:number}[]; type?:RoomType; doorSide?:'north'|'south'|'east'|'west'; doorOffset?:number; doorHinge?:'left'|'right'; doorAngle?:number; doorSwing?:'in'|'out'; windowSide?:'north'|'south'|'east'|'west'|'none'; windowOffset?:number; windowWidth?:number };
const inferRoomType=(name:string):RoomType=>{const value=name.toLowerCase();if(value.includes('客廳')||value.includes('起居'))return'living';if(value.includes('臥')||value.includes('房'))return'bedroom';if(value.includes('餐'))return'dining';if(value.includes('廚'))return'kitchen';if(value.includes('衛浴')||value.includes('浴室')||value.includes('廁'))return'bathroom';if(value.includes('書')||value.includes('工作'))return'study';return'other';};
type FurnitureKind='bed'|'sofa'|'dining-table'|'chair'|'wardrobe'|'tv-cabinet'|'desk'|'kitchen-counter'|'fridge'|'curtain'|'ceiling-light'|'plant'|'tv-screen'|'box';
type FurnitureItem = {id:string;name:string;x:number;z:number;width:number;depth:number;height:number;rotation:number;color:string;kind?:FurnitureKind};
const FURNITURE_CATALOG:{kind:FurnitureKind;name:string;width:number;depth:number;height:number;color:string}[]=[
  {kind:'bed',name:'雙人床',width:1.8,depth:2,height:.38,color:'#d7c2aa'},
  {kind:'sofa',name:'三人沙發',width:2.1,depth:.85,height:.78,color:'#9b8068'},
  {kind:'dining-table',name:'餐桌',width:1.5,depth:.85,height:.76,color:'#a98562'},
  {kind:'chair',name:'餐椅',width:.48,depth:.5,height:.88,color:'#8b7764'},
  {kind:'wardrobe',name:'衣櫃',width:1.6,depth:.62,height:2.1,color:'#c5ad91'},
  {kind:'tv-cabinet',name:'電視櫃',width:1.6,depth:.42,height:.52,color:'#a58b70'},
  {kind:'desk',name:'書桌',width:1.2,depth:.62,height:.76,color:'#a98562'},
  {kind:'kitchen-counter',name:'廚具檯面',width:1.8,depth:.62,height:.9,color:'#b8a18a'},
  {kind:'fridge',name:'雙門冰箱',width:.72,depth:.72,height:1.85,color:'#cbd2d5'},
  {kind:'curtain',name:'落地窗簾',width:1.8,depth:.16,height:2.35,color:'#d8d1c5'},
  {kind:'ceiling-light',name:'吸頂燈',width:.48,depth:.48,height:.14,color:'#e8dfc7'},
  {kind:'plant',name:'室內植栽',width:.5,depth:.5,height:1.25,color:'#638b62'},
  {kind:'tv-screen',name:'液晶電視',width:1.35,depth:.12,height:.82,color:'#252a30'},
  {kind:'box',name:'自訂方塊',width:1.2,depth:.7,height:.75,color:'#b8a18a'}
];
type PlanBounds = {left:number;right:number;top:number;bottom:number};

function furnitureCorners(item:FurnitureItem){
  const angle=item.rotation*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle);
  return [[-item.width/2,-item.depth/2],[item.width/2,-item.depth/2],[item.width/2,item.depth/2],[-item.width/2,item.depth/2]].map(([x,z])=>({x:item.x+x*cos+z*sin,z:item.z-x*sin+z*cos}));
}
function clampFurnitureGroupToFloor(items:FurnitureItem[],roomWidth:number,roomDepth:number):FurnitureItem[]{
  if(!items.length)return items;
  const points=items.flatMap(furnitureCorners);
  const left=Math.min(...points.map(p=>p.x)),right=Math.max(...points.map(p=>p.x));
  const back=Math.min(...points.map(p=>p.z)),front=Math.max(...points.map(p=>p.z));
  const dx=right-left>roomWidth?-(left+right)/2:left< -roomWidth/2?-roomWidth/2-left:right>roomWidth/2?roomWidth/2-right:0;
  const dz=front-back>roomDepth?-(back+front)/2:back< -roomDepth/2?-roomDepth/2-back:front>roomDepth/2?roomDepth/2-front:0;
  return items.map(item=>clampFurnitureToFloor({...item,x:item.x+dx,z:item.z+dz},roomWidth,roomDepth));
}
function clampFurnitureToFloor(item:FurnitureItem,roomWidth:number,roomDepth:number):FurnitureItem{
  const angle=item.rotation*Math.PI/180;
  const halfX=(Math.abs(Math.cos(angle))*item.width+Math.abs(Math.sin(angle))*item.depth)/2;
  const halfZ=(Math.abs(Math.sin(angle))*item.width+Math.abs(Math.cos(angle))*item.depth)/2;
  const minX=-roomWidth/2+halfX,maxX=roomWidth/2-halfX;
  const minZ=-roomDepth/2+halfZ,maxZ=roomDepth/2-halfZ;
  return {...item,x:minX>maxX?0:Math.max(minX,Math.min(maxX,item.x)),z:minZ>maxZ?0:Math.max(minZ,Math.min(maxZ,item.z))};
}
function furnitureClearanceOverlap(a:FurnitureItem,b:FurnitureItem,gap:number){
  const expanded:FurnitureItem={...a,width:a.width+gap*2,depth:a.depth+gap*2};
  return furnitureOverlap(expanded,b);
}

function furnitureOverlap(a:FurnitureItem,b:FurnitureItem){
  const ac=furnitureCorners(a),bc=furnitureCorners(b);
  const axes=[{x:Math.cos(a.rotation*Math.PI/180),z:-Math.sin(a.rotation*Math.PI/180)},{x:Math.sin(a.rotation*Math.PI/180),z:Math.cos(a.rotation*Math.PI/180)},{x:Math.cos(b.rotation*Math.PI/180),z:-Math.sin(b.rotation*Math.PI/180)},{x:Math.sin(b.rotation*Math.PI/180),z:Math.cos(b.rotation*Math.PI/180)}];
  return axes.every(axis=>{const ap=ac.map(p=>p.x*axis.x+p.z*axis.z),bp=bc.map(p=>p.x*axis.x+p.z*axis.z);return Math.min(...ap)<=Math.max(...bp)+.025&&Math.min(...bp)<=Math.max(...ap)+.025;});
}
function furnitureDistance(a:FurnitureItem,b:FurnitureItem){
  if(furnitureOverlap(a,b))return 0;
  const ac=furnitureCorners(a),bc=furnitureCorners(b);
  const pointToSegment=(p:{x:number;z:number},v:{x:number;z:number},w:{x:number;z:number})=>{
    const dx=w.x-v.x,dz=w.z-v.z,length=dx*dx+dz*dz;
    const t=length?Math.max(0,Math.min(1,((p.x-v.x)*dx+(p.z-v.z)*dz)/length)):0;
    return Math.hypot(p.x-(v.x+t*dx),p.z-(v.z+t*dz));
  };
  let minimum=Infinity;
  for(let i=0;i<4;i++)for(let j=0;j<4;j++){
    const a1=ac[i],a2=ac[(i+1)%4],b1=bc[j],b2=bc[(j+1)%4];
    minimum=Math.min(minimum,pointToSegment(a1,b1,b2),pointToSegment(a2,b1,b2),pointToSegment(b1,a1,a2),pointToSegment(b2,a1,a2));
  }
  return minimum;
}
const DEFAULT_PLAN_BOUNDS:PlanBounds={left:0,right:1,top:0,bottom:1};

function derivePlanBounds(analysis:PlanAnalysis):PlanBounds{
  const xs:number[]=[],ys:number[]=[];
  for(const line of analysis.lines){
    if(line.axis==='horizontal'){
      xs.push(line.start,line.end);ys.push(line.position);
    }else{
      xs.push(line.position);ys.push(line.start,line.end);
    }
  }
  for(const wall of analysis.wallSegments??[]){xs.push(wall.x1,wall.x2);ys.push(wall.y1,wall.y2);}
  for(const room of analysis.roomCandidates){
    xs.push(room.x-room.width/2,room.x+room.width/2);
    ys.push(room.y-room.height/2,room.y+room.height/2);
  }
  if(xs.length<2||ys.length<2)return DEFAULT_PLAN_BOUNDS;
  const minX=Math.max(0,Math.min(...xs)),maxX=Math.min(1,Math.max(...xs));
  const minY=Math.max(0,Math.min(...ys)),maxY=Math.min(1,Math.max(...ys));
  if(maxX-minX<.12||maxY-minY<.12)return DEFAULT_PLAN_BOUNDS;
  const padX=(maxX-minX)*.012,padY=(maxY-minY)*.012;
  return {
    left:Math.max(0,minX-padX),right:Math.min(1,maxX+padX),
    top:Math.max(0,minY-padY),bottom:Math.min(1,maxY+padY),
  };
}

function buildAutomaticRooms(analysis:PlanAnalysis,roomWidth:number,roomDepth:number,bounds:PlanBounds):RoomZone[]{
  const spanX=Math.max(.2,bounds.right-bounds.left),spanZ=Math.max(.2,bounds.bottom-bounds.top);
  const labelNames:Record<string,string>={
    living:'客廳',bedroom:'臥室',kitchen:'廚房',bathroom:'衛浴',
    balcony:'陽台',entry:'玄關',closet:'收納室',corridor:'走道',
    dining:'餐廳',utility:'工作陽台',storage:'儲藏室',
    multipurpose:'多功能室',outdoor_unit:'設備陽台',stairs:'樓梯',
    elevator:'電梯',elevator_hall:'電梯廳',outdoor:'戶外空間',
    room_generic:'空間',
  };
  const candidates=analysis.roomCandidates
    .filter(candidate=>candidate.score>=.3&&candidate.width>=.045&&candidate.height>=.045)
    .sort((a,b)=>b.score-a.score)
    .filter((candidate,index,all)=>{
      const area=Math.max(.000001,candidate.width*candidate.height);
      return !all.slice(0,index).some(existing=>{
        const overlapWidth=Math.max(0,Math.min(candidate.x+candidate.width/2,existing.x+existing.width/2)-Math.max(candidate.x-candidate.width/2,existing.x-existing.width/2));
        const overlapHeight=Math.max(0,Math.min(candidate.y+candidate.height/2,existing.y+existing.height/2)-Math.max(candidate.y-candidate.height/2,existing.y-existing.height/2));
        const overlap=overlapWidth*overlapHeight;
        const smaller=Math.min(area,Math.max(.000001,existing.width*existing.height));
        const union=area+existing.width*existing.height-overlap;
        return overlap/smaller>.86||overlap/Math.max(.000001,union)>.72;
      });
    })
    .slice(0,12);
  return candidates.map((candidate,index)=>{
    const width=Math.max(.8,Math.min(roomWidth*.98,candidate.width/spanX*roomWidth));
    const depth=Math.max(.8,Math.min(roomDepth*.98,candidate.height/spanZ*roomDepth));
    const centerX=(candidate.x-bounds.left)/spanX,centerZ=(candidate.y-bounds.top)/spanZ;
    const name=labelNames[candidate.label??'']??('自動辨識空間 '+(index+1));
    return {
      id:crypto.randomUUID(),name,type:inferRoomType(name),
      x:Math.max(-roomWidth/2+width/2,Math.min(roomWidth/2-width/2,(centerX-.5)*roomWidth)),
      z:Math.max(-roomDepth/2+depth/2,Math.min(roomDepth/2-depth/2,(centerZ-.5)*roomDepth)),
      width,depth,
      polygon:candidate.polygon?.map(([px,pz])=>({
        x:((px-bounds.left)/spanX-.5)*roomWidth,
        z:((pz-bounds.top)/spanZ-.5)*roomDepth,
      })),
    };
  });
}

const IMAGE_DB_NAME='wangjin-ai-home-assets-v1';
const IMAGE_STORE='assets';
function openImageDb():Promise<IDBDatabase>{return new Promise((resolve,reject)=>{const request=indexedDB.open(IMAGE_DB_NAME,1);request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains(IMAGE_STORE))request.result.createObjectStore(IMAGE_STORE);};request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});}
async function savePlanImage(file:File):Promise<void>{const db=await openImageDb();await new Promise<void>((resolve,reject)=>{const tx=db.transaction(IMAGE_STORE,'readwrite');tx.objectStore(IMAGE_STORE).put({blob:file,name:file.name},'current');tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);});db.close();}
async function loadPlanImage():Promise<{blob:Blob;name:string}|null>{const db=await openImageDb();const result=await new Promise<{blob:Blob;name:string}|null>((resolve,reject)=>{const request=db.transaction(IMAGE_STORE,'readonly').objectStore(IMAGE_STORE).get('current');request.onsuccess=()=>resolve(request.result??null);request.onerror=()=>reject(request.error);});db.close();return result;}
async function deletePlanImage():Promise<void>{const db=await openImageDb();await new Promise<void>((resolve,reject)=>{const tx=db.transaction(IMAGE_STORE,'readwrite');tx.objectStore(IMAGE_STORE).delete('current');tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);});db.close();}

type CameraPreset='perspective'|'front'|'side'|'top';

function Scene({ view, cameraPreset, styleMode, surfaceMode, lightingMode, ceiling, planLines, wallSegments, openingCandidates, rooms, furnitureItems, focusRoom, roomWidth, roomDepth, doorSide, doorOffset, doorWidth, windowSide, windowOffset, windowWidth, planBounds, onReady, onFurnitureMove }: { view: ViewMode; cameraPreset: CameraPreset; styleMode: StyleMode; surfaceMode: SurfaceMode; lightingMode: LightingMode; ceiling: boolean; planLines: PlanLine[]; wallSegments: PlanWallSegment[]; openingCandidates: PlanOpeningCandidate[]; rooms: RoomZone[]; furnitureItems: FurnitureItem[]; onFurnitureMove: (id:string,x:number,z:number)=>void; focusRoom: RoomZone | null; roomWidth: number; roomDepth: number; doorSide: string; doorOffset: number; doorWidth: number; windowSide: string; windowOffset: number; windowWidth: number; planBounds:PlanBounds; onReady?: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const api = useRef<{ camera: THREE.PerspectiveCamera; renderer: THREE.WebGLRenderer; scene: THREE.Scene } | null>(null);
  const furnitureMoveRef=useRef(onFurnitureMove);
  furnitureMoveRef.current=onFurnitureMove;

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const scene = new THREE.Scene();
    const lighting={day:{background:'#e8edf2',fog:'#e8edf2',hemi:2.1,sun:2.3,sunColor:0xffffff,fill:0.22},evening:{background:'#d8c3ad',fog:'#d8c3ad',hemi:1.35,sun:1.25,sunColor:0xffc58a,fill:0.42},night:{background:'#182536',fog:'#182536',hemi:.48,sun:.28,sunColor:0x9db9e8,fill:.72}}[lightingMode];
    scene.background = new THREE.Color(lighting.background);
    scene.fog = new THREE.Fog(lighting.fog, 22, 48);
    const camera = new THREE.PerspectiveCamera(48, el.clientWidth / Math.max(el.clientHeight, 1), 0.1, 100);
    camera.position.set(roomWidth*1.0, roomWidth*.9, roomDepth*1.2);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(el.clientWidth, el.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    el.appendChild(renderer.domElement);

    scene.add(new THREE.HemisphereLight(0xffffff, 0x687487, lighting.hemi));
    const sun = new THREE.DirectionalLight(lighting.sunColor, lighting.sun);
    sun.position.set(7, 13, 8); sun.castShadow = true; scene.add(sun);
    const interiorFill=new THREE.PointLight(lightingMode==='night'?0xffd6a0:0xffedcf,lighting.fill,Math.max(roomWidth,roomDepth)*2.4,2);
    interiorFill.position.set(0,2.65,0);scene.add(interiorFill);

    const floorColors:Record<SurfaceMode,string>={oak:'#ffffff',light:'#ffffff',stone:'#ffffff'};
    const wallColors:Record<SurfaceMode,string>={oak:'#f0e9df',light:'#f8fafc',stone:'#dedbd4'};
    const doorMat=new THREE.MeshStandardMaterial({color:'#9a7658',roughness:.62});
    const collisionDoorMat=new THREE.MeshStandardMaterial({color:'#d58b45',roughness:.62});
    const metalMat=new THREE.MeshStandardMaterial({color:'#b9a477',metalness:.72,roughness:.28});
    const makeSurfaceTexture=(kind:SurfaceMode)=>{
      const canvas=document.createElement('canvas');canvas.width=canvas.height=512;
      const ctx=canvas.getContext('2d');
      if(!ctx)return null;
      if(kind==='oak'){
        ctx.fillStyle='#c7ad8c';ctx.fillRect(0,0,512,512);
        for(let row=0;row<4;row++){
          const offset=row%2?-92:0;
          for(let x=offset;x<512;x+=184){
            ctx.fillStyle=['#c9b08f','#bfa582','#d0b895','#c3aa89'][(row+Math.abs(Math.floor(x/184)))%4];
            ctx.fillRect(x+1,row*128+1,182,126);
            ctx.strokeStyle='rgba(92,65,42,.22)';ctx.lineWidth=2;ctx.strokeRect(x+1,row*128+1,182,126);
            for(let g=0;g<9;g++){
              const gx=x+12+g*19,gy=row*128+12+(g%3)*31;
              ctx.strokeStyle='rgba(105,76,49,'+(.08+(g%3)*.025)+')';ctx.lineWidth=1;
              ctx.beginPath();ctx.moveTo(gx,gy);ctx.bezierCurveTo(gx+18,gy-5,gx+35,gy+8,gx+58,gy+2);ctx.stroke();
            }
          }
        }
      }else if(kind==='light'){
        ctx.fillStyle='#e4e7e8';ctx.fillRect(0,0,512,512);
        for(let y=0;y<512;y+=128)for(let x=0;x<512;x+=128){
          ctx.fillStyle=(x/128+y/128)%2?'#e9ebec':'#dfe3e5';ctx.fillRect(x+2,y+2,124,124);
          ctx.strokeStyle='rgba(110,120,126,.24)';ctx.lineWidth=2;ctx.strokeRect(x+2,y+2,124,124);
        }
      }else{
        ctx.fillStyle='#969b9e';ctx.fillRect(0,0,512,512);
        for(let i=0;i<1450;i++){
          const x=(i*97)%512,y=(i*193)%512,r=1+(i%5);
          ctx.fillStyle=i%2?'rgba(255,255,255,.10)':'rgba(47,54,58,.09)';
          ctx.beginPath();ctx.ellipse(x,y,r*2,r,((i%7)*Math.PI)/7,0,Math.PI*2);ctx.fill();
        }
        for(let i=0;i<18;i++){
          ctx.strokeStyle='rgba(65,72,76,.10)';ctx.lineWidth=2+i%3;
          ctx.beginPath();ctx.moveTo((i*71)%512,0);ctx.bezierCurveTo((i*37)%512,160,(i*113)%512,340,(i*59)%512,512);ctx.stroke();
        }
      }
      const texture=new THREE.CanvasTexture(canvas);
      texture.colorSpace=THREE.SRGBColorSpace;texture.wrapS=texture.wrapT=THREE.RepeatWrapping;
      texture.repeat.set(Math.max(1,roomWidth/3),Math.max(1,roomDepth/3));
      texture.anisotropy=renderer.capabilities.getMaxAnisotropy();
      return texture;
    };
    const floorTexture=makeSurfaceTexture(surfaceMode);
    const wallCanvas=document.createElement('canvas');wallCanvas.width=wallCanvas.height=256;
    const wallCtx=wallCanvas.getContext('2d');
    if(wallCtx){
      wallCtx.fillStyle=wallColors[surfaceMode];wallCtx.fillRect(0,0,256,256);
      for(let i=0;i<1800;i++){
        const x=(i*73)%256,y=(i*151)%256;
        wallCtx.fillStyle=i%2?'rgba(255,255,255,.055)':'rgba(105,98,88,.035)';
        wallCtx.fillRect(x,y,1+(i%3),1+(i%2));
      }
    }
    const wallTexture=new THREE.CanvasTexture(wallCanvas);wallTexture.colorSpace=THREE.SRGBColorSpace;
    wallTexture.wrapS=wallTexture.wrapT=THREE.RepeatWrapping;wallTexture.repeat.set(2,2);
    const floorMat = new THREE.MeshStandardMaterial({ color: floorColors[surfaceMode], map:floorTexture, roughness: surfaceMode==='stone'?.68:.88 });
    const wallMat = new THREE.MeshStandardMaterial({ color: wallColors[surfaceMode], map:wallTexture, roughness: 0.92 });
    const floor = new THREE.Mesh(new THREE.BoxGeometry(roomWidth, 0.18, roomDepth), floorMat);
    floor.position.y = -0.09; floor.receiveShadow = true; scene.add(floor);
    for(const room of rooms){
      const zoneWidth=Math.min(room.width,roomWidth),zoneDepth=Math.min(room.depth,roomDepth);
      const zoneX=THREE.MathUtils.clamp(room.x,-roomWidth/2+zoneWidth/2,roomWidth/2-zoneWidth/2);
      const zoneZ=THREE.MathUtils.clamp(room.z,-roomDepth/2+zoneDepth/2,roomDepth/2-zoneDepth/2);
      const zoneMaterial=new THREE.MeshStandardMaterial({color:'#8eb8c9',transparent:true,opacity:.22,roughness:1,side:THREE.DoubleSide});
      let zone:THREE.Mesh;
      if(room.polygon&&room.polygon.length>=3){
        const shape=new THREE.Shape();
        room.polygon.forEach((point,index)=>index===0?shape.moveTo(point.x,-point.z):shape.lineTo(point.x,-point.z));
        shape.closePath();
        zone=new THREE.Mesh(new THREE.ShapeGeometry(shape),zoneMaterial);
        zone.rotation.x=-Math.PI/2;zone.position.y=.012;
      }else{
        zone=new THREE.Mesh(new THREE.PlaneGeometry(zoneWidth,zoneDepth),zoneMaterial);
        zone.rotation.x=-Math.PI/2;zone.position.set(zoneX,0.012,zoneZ);
      }
      scene.add(zone);
      const canvas=document.createElement('canvas');canvas.width=512;canvas.height=128;
      const ctx=canvas.getContext('2d');
      if(ctx){ctx.fillStyle='rgba(255,255,255,.88)';ctx.fillRect(8,8,496,112);ctx.strokeStyle='#5b8190';ctx.lineWidth=5;ctx.strokeRect(8,8,496,112);ctx.fillStyle='#243b46';ctx.font='bold 48px sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(room.name.slice(0,14),256,64);}
      const texture=new THREE.CanvasTexture(canvas);
      const label=new THREE.Sprite(new THREE.SpriteMaterial({map:texture,transparent:true,depthTest:false}));
      label.position.set(zoneX,.08,zoneZ);label.scale.set(Math.min(zoneWidth*.72,3.2),Math.min(zoneDepth*.22,.75),1);scene.add(label);
    }

    const addWall = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallMat);
      mesh.position.set(x, y, z); mesh.castShadow = true; mesh.receiveShadow = true; scene.add(mesh);
    };
    const wallH = 3.1, thick = 0.16;
    // Room rectangles create conceptual interior partitions; outer-edge segments are omitted.
    const partitionKeys=new Set<string>();
    const addRoomPartition=(axis:'h'|'v',fixed:number,start:number,end:number,doorConfigs:{center:number;hinge:'left'|'right';angle:number;swing:'in'|'out';side:'north'|'south'|'east'|'west'}[]=[],windowConfigs:{center:number;width:number}[]=[] )=>{
      const rounded=(value:number)=>Math.round(value*100)/100;
      // Keep a clear pier between a door opening and any configured window on the same wall.
      const safeWindowConfigs=windowConfigs.filter(window=>{
        const halfWindow=window.width/2;
        // Keep windows only when they are sufficiently far from every door opening.
        return !doorConfigs.some(door=>Math.abs(window.center-door.center)<halfWindow+.57);
      });
      // Requests from adjacent rooms can describe the same shared-wall window.
      // Collapse strongly overlapping intervals so the wall is cut only once.
      const uniqueWindows:{center:number;width:number}[]=[];
      for(const window of [...safeWindowConfigs].filter(item=>Number.isFinite(item.center)&&Number.isFinite(item.width)&&item.width>=.45).sort((a,b)=>a.center-b.center)){
        const overlapIndex=uniqueWindows.findIndex(existing=>{
          const overlap=Math.max(0,Math.min(existing.center+existing.width/2,window.center+window.width/2)-Math.max(existing.center-existing.width/2,window.center-window.width/2));
          return overlap/Math.min(existing.width,window.width)>=.65;
        });
        if(overlapIndex<0)uniqueWindows.push({...window});
        else if(window.width>uniqueWindows[overlapIndex].width)uniqueWindows[overlapIndex]={...window};
      }
      const key=[axis,rounded(fixed),rounded(start),rounded(end)].join(':');
      if(partitionKeys.has(key)||end-start<.35)return;
      partitionKeys.add(key);
      const addSegment=(a:number,b:number)=>{
        if(b-a<.08)return;
        const cuts=uniqueWindows.map(item=>({left:Math.max(a,item.center-item.width/2),right:Math.min(b,item.center+item.width/2)})).filter(item=>item.right-item.left>.25).sort((x,y)=>x.left-y.left);
        if(!cuts.length){
          if(axis==='h')addWall(b-a,wallH,.12,(a+b)/2,wallH/2,fixed);
          else addWall(.12,wallH,b-a,fixed,wallH/2,(a+b)/2);
          return;
        }
        const addBand=(from:number,to:number,bottom:number,top:number)=>{
          if(to-from<.06||top-bottom<.06)return;
          const h=top-bottom;
          if(axis==='h')addWall(to-from,h,.12,(from+to)/2,bottom+h/2,fixed);
          else addWall(.12,h,to-from,fixed,bottom+h/2,(from+to)/2);
        };
        let cursor=a;
        for(const cut of cuts){
          if(cut.left>cursor)addBand(cursor,cut.left,0,wallH);
          addBand(cut.left,cut.right,0,.88);
          addBand(cut.left,cut.right,1.93,wallH);
          cursor=Math.max(cursor,cut.right);
        }
        if(cursor<b)addBand(cursor,b,0,wallH);
      };
      // Keep distinct door requests on a merged wall; discard duplicate requests
      // generated by overlapping room rectangles and preserve a small pier between doors.
      const configs=[...doorConfigs].filter(item=>Number.isFinite(item.center)).sort((a,b)=>a.center-b.center);
      const uniqueConfigs:{center:number;hinge:'left'|'right';angle:number;swing:'in'|'out';side:'north'|'south'|'east'|'west'}[]=[];
      for(const item of configs){
        const safe=THREE.MathUtils.clamp(item.center,start+.48,end-.48);
        if(!uniqueConfigs.length||safe-uniqueConfigs[uniqueConfigs.length-1].center>=1.08)uniqueConfigs.push({...item,center:safe,angle:THREE.MathUtils.clamp(item.angle,0,110)});
      }
      if(!uniqueConfigs.length){addSegment(start,end);return;}
      const openings=uniqueConfigs.map(item=>({
        ...item,left:Math.max(start,item.center-.45),right:Math.min(end,item.center+.45),
      })).filter(opening=>opening.right-opening.left>=.55);
      let cursor=start;
      for(const opening of openings){
        addSegment(cursor,opening.left);
        if(opening.right>opening.left){
          const openingWidth=opening.right-opening.left;
          if(axis==='h')addWall(openingWidth,.14,.13,(opening.left+opening.right)/2,wallH-.07,fixed);
          else addWall(.13,.14,openingWidth,fixed,wallH-.07,(opening.left+opening.right)/2);
          // Add a slightly ajar interior door leaf at the left jamb.
          // The group pivot sits on the hinge edge so the panel reads as open in 3D.
          if(openingWidth>=.62){
            const leafWidth=Math.max(.5,openingWidth-.08);
            const leafHeight=2.06;
            const leafGroup=new THREE.Group();
            const hingeAtRight=opening.hinge==='right';
            const hingeCoordinate=hingeAtRight?opening.right:opening.left;
            leafGroup.position.set(axis==='h'?hingeCoordinate:fixed,0,axis==='h'?fixed:hingeCoordinate);
            const baseAngle=axis==='h'?0:Math.PI/2;
            const hingeX=axis==='h'?hingeCoordinate:fixed;
            const hingeZ=axis==='h'?fixed:hingeCoordinate;
            const signedHalf=(hingeAtRight?-1:1)*leafWidth/2;
            const inwardNormal=opening.side==='north'?{x:0,z:1}:opening.side==='south'?{x:0,z:-1}:opening.side==='west'?{x:1,z:0}:{x:-1,z:0};
            const positiveTipX=Math.cos(baseAngle+.08)*(hingeAtRight?-1:1);
            const positiveTipZ=-Math.sin(baseAngle+.08)*(hingeAtRight?-1:1);
            const positiveDot=positiveTipX*inwardNormal.x+positiveTipZ*inwardNormal.z;
            const inwardSign=positiveDot>=0?1:-1;
            const swingSign=(opening.swing==='out'?-1:1)*inwardSign;
            const overlapsFurniture=(angle:number)=>{
              const theta=baseAngle+swingSign*angle*Math.PI/180;
              const centerX=hingeX+Math.cos(theta)*signedHalf;
              const centerZ=hingeZ-Math.sin(theta)*signedHalf;
              const doorHalfX=(Math.abs(Math.cos(theta))*leafWidth+Math.abs(Math.sin(theta))*.045)/2;
              const doorHalfZ=(Math.abs(Math.sin(theta))*leafWidth+Math.abs(Math.cos(theta))*.045)/2;
              return furnitureItems.some(item=>{
                const itemAngle=item.rotation*Math.PI/180;
                const itemHalfX=(Math.abs(Math.cos(itemAngle))*item.width+Math.abs(Math.sin(itemAngle))*item.depth)/2;
                const itemHalfZ=(Math.abs(Math.sin(itemAngle))*item.width+Math.abs(Math.cos(itemAngle))*item.depth)/2;
                return Math.abs(centerX-item.x)<doorHalfX+itemHalfX+.04&&Math.abs(centerZ-item.z)<doorHalfZ+itemHalfZ+.04;
              });
            };
            const swingPathBlocked=(angle:number)=>{
              for(let step=5;step<angle;step+=5)if(overlapsFurniture(step))return true;
              return overlapsFurniture(angle);
            };
            let safeAngle=opening.angle;
            while(safeAngle>0&&swingPathBlocked(safeAngle))safeAngle=Math.max(0,safeAngle-5);
            leafGroup.rotation.y=baseAngle+swingSign*safeAngle*Math.PI/180;
            if(safeAngle<opening.angle)leafGroup.userData.collisionAdjusted=true;
            const leafPanel=new THREE.Mesh(new THREE.BoxGeometry(leafWidth,leafHeight,.045),safeAngle<opening.angle?collisionDoorMat:doorMat);
            leafPanel.position.set((hingeAtRight?-1:1)*leafWidth/2,leafHeight/2,0);
            leafPanel.castShadow=true;leafPanel.receiveShadow=true;leafGroup.add(leafPanel);
            const insetMat=new THREE.MeshStandardMaterial({color:'#b18b68',roughness:.68});
            for(const [y,h] of [[.58,.68],[1.48,.68]] as [number,number][]){
              const inset=new THREE.Mesh(new THREE.BoxGeometry(leafWidth*.68,h,.014),insetMat);
              inset.position.set((hingeAtRight?-1:1)*leafWidth/2,y,.027);leafGroup.add(inset);
            }
            const hingeMat=new THREE.MeshStandardMaterial({color:'#c6ad79',metalness:.68,roughness:.32});
            for(const y of [.28,1.02,1.78]){
              const hinge=new THREE.Mesh(new THREE.BoxGeometry(.045,.14,.035),hingeMat);
              hinge.position.set((hingeAtRight?-1:1)*.035,y,-.027);leafGroup.add(hinge);
            }
            const knob=new THREE.Mesh(new THREE.SphereGeometry(.042,12,10),metalMat);
            knob.position.set((hingeAtRight?-1:1)*leafWidth*.82,1.0,.055);leafGroup.add(knob);
            scene.add(leafGroup);
          }
        }
        cursor=Math.max(cursor,opening.right);
      }
      addSegment(cursor,end);
    };
    type PartitionRequest={axis:'h'|'v';fixed:number;start:number;end:number;doorConfigs:{center:number;hinge:'left'|'right';angle:number;swing:'in'|'out';side:'north'|'south'|'east'|'west'}[];windowConfigs:{center:number;width:number}[]};
    const partitionRequests:PartitionRequest[]=[];
    const roomWindowFrameMat=new THREE.MeshStandardMaterial({color:'#f4f0e8',roughness:.48,metalness:.08});
    const roomWindowGlassMat=new THREE.MeshPhysicalMaterial({color:'#a9d5e8',transparent:true,opacity:.72,roughness:.12,metalness:.04,side:THREE.DoubleSide});
    const roomWindowVisualKeys:{axis:'h'|'v';fixed:number;center:number;width:number}[]=[];
    const addRoomWindowVisual=(axis:'h'|'v',fixed:number,start:number,end:number,room:RoomZone,side:'north'|'south'|'east'|'west')=>{
      if(room.windowSide!==side)return;
      const span=end-start,width=Math.min(room.windowWidth??1.5,span*.72);
      if(width<.45)return;
      const center=start+THREE.MathUtils.clamp(room.windowOffset??.5,.1,.9)*span;
      const doorCenter=start+THREE.MathUtils.clamp(room.doorOffset??.5,.15,.85)*span;
      if(room.doorSide===side&&Math.abs(center-doorCenter)<width/2+.57)return;
      const duplicate=roomWindowVisualKeys.some(existing=>{
        if(existing.axis!==axis||Math.abs(existing.fixed-fixed)>.08)return false;
        const overlap=Math.max(0,Math.min(existing.center+existing.width/2,center+width/2)-Math.max(existing.center-existing.width/2,center-width/2));
        return overlap/Math.min(existing.width,width)>=.65;
      });
      if(duplicate)return;
      roomWindowVisualKeys.push({axis,fixed,center,width});
      const height=1.05,sill=.88,frame=.065,depth=.055,y=sill+height/2;
      const make=(w:number,h:number,d:number,x:number,yy:number,z:number,mat:THREE.Material)=>{
        const mesh=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mat);
        mesh.position.set(x,yy,z);mesh.castShadow=true;mesh.receiveShadow=true;scene.add(mesh);
      };
      if(axis==='h'){
        const face=fixed+(side==='north'?.075:-.075);
        make(width-frame*2,height-frame*2,depth,center,y,face,roomWindowGlassMat);
        make(width,frame,depth,center,sill+height-frame/2,face,roomWindowFrameMat);
        make(width,frame,depth,center,sill+frame/2,face,roomWindowFrameMat);
        make(frame,height,depth,center-width/2+frame/2,y,face,roomWindowFrameMat);
        make(frame,height,depth,center+width/2-frame/2,y,face,roomWindowFrameMat);
        make(.045,height-frame*2,depth,center,y,face,roomWindowFrameMat);
        make(width-frame*2,.045,depth,center,sill+height*.52,face,roomWindowFrameMat);
        make(width+.16,.075,.13,center,sill-.025,face+(side==='north'?.025:-.025),roomWindowFrameMat);
      }else{
        const face=fixed+(side==='west'?.075:-.075);
        make(depth,height-frame*2,width-frame*2,face,y,center,roomWindowGlassMat);
        make(depth,frame,width,face,sill+height-frame/2,center,roomWindowFrameMat);
        make(depth,frame,width,face,sill+frame/2,center,roomWindowFrameMat);
        make(depth,height,frame,face,y,center-width/2+frame/2,roomWindowFrameMat);
        make(depth,height,frame,face,y,center+width/2-frame/2,roomWindowFrameMat);
        make(depth,height-frame*2,.045,face,y,center,roomWindowFrameMat);
        make(depth,.045,width-frame*2,face,sill+height*.52,center,roomWindowFrameMat);
        make(.13,.075,width+.16,face+(side==='west'?.025:-.025),sill-.025,center,roomWindowFrameMat);
      }
    };
    const requestPartition=(axis:'h'|'v',fixed:number,start:number,end:number,room:RoomZone,side:'north'|'south'|'east'|'west')=>{
      if(end-start<.35)return;
      addRoomWindowVisual(axis,fixed,start,end,room,side);
      const hasDoor=room.doorSide===side;
      const offset=THREE.MathUtils.clamp(room.doorOffset??.5,.15,.85);
      const hasWindow=room.windowSide===side;
      const windowWidth=Math.min(room.windowWidth??1.5,(end-start)*.72);
      partitionRequests.push({axis,fixed,start,end,doorConfigs:hasDoor?[{center:start+(end-start)*offset,hinge:room.doorHinge==='right'?'right':'left',angle:Number.isFinite(room.doorAngle)?THREE.MathUtils.clamp(room.doorAngle!,0,110):70,swing:room.doorSwing==='out'?'out':'in',side}]:[],windowConfigs:hasWindow&&windowWidth>=.45?[{center:start+(end-start)*THREE.MathUtils.clamp(room.windowOffset??.5,.1,.9),width:windowWidth}]:[]});
    };
    // When AI wall vectors are available, they are the source of truth.
    // Do not invent rectangular partitions from room bounding boxes.
    if(!wallSegments.length) for(const room of rooms){
      const w=Math.min(room.width,roomWidth),d=Math.min(room.depth,roomDepth);
      const cx=THREE.MathUtils.clamp(room.x,-roomWidth/2+w/2,roomWidth/2-w/2);
      const cz=THREE.MathUtils.clamp(room.z,-roomDepth/2+d/2,roomDepth/2-d/2);
      const left=cx-w/2,right=cx+w/2,near=cz-d/2,far=cz+d/2;
      if(near>-roomDepth/2+.18)requestPartition('h',near,left,right,room,'north');else addRoomWindowVisual('h',near,left,right,room,'north');
      if(far<roomDepth/2-.18)requestPartition('h',far,left,right,room,'south');else addRoomWindowVisual('h',far,left,right,room,'south');
      if(left>-roomWidth/2+.18)requestPartition('v',left,near,far,room,'west');else addRoomWindowVisual('v',left,near,far,room,'west');
      if(right<roomWidth/2-.18)requestPartition('v',right,near,far,room,'east');else addRoomWindowVisual('v',right,near,far,room,'east');
    }
    // Merge collinear overlapping/adjacent room edges into one physical wall.
    // Door requests are retained as positions along the merged wall.
    const partitionGroups=new Map<string,PartitionRequest[]>();
    for(const request of partitionRequests){
      const key=request.axis+':'+Math.round(request.fixed/.08);
      const group=partitionGroups.get(key)??[];
      group.push(request);partitionGroups.set(key,group);
    }
    for(const group of partitionGroups.values()){
      group.sort((a,b)=>a.start-b.start);
      let merged:PartitionRequest|null=null;
      const flush=()=>{
        if(!merged)return;
        addRoomPartition(merged.axis,merged.fixed,merged.start,merged.end,merged.doorConfigs,merged.windowConfigs);
        merged=null;
      };
      for(const request of group){
        if(!merged){merged={...request,doorConfigs:[...request.doorConfigs],windowConfigs:[...request.windowConfigs]};continue;}
        const sameLine=Math.abs(request.fixed-merged.fixed)<=.08;
        if(sameLine&&request.start<=merged.end+.06){
          merged.end=Math.max(merged.end,request.end);merged.windowConfigs.push(...request.windowConfigs);
          merged.doorConfigs.push(...request.doorConfigs);
        }else{flush();merged={...request,doorConfigs:[...request.doorConfigs],windowConfigs:[...request.windowConfigs]};}
      }
      flush();
    }
    const addHorizontalOpeningWall = (z:number, side:string) => {
      const isDoor = side === doorSide;
      const isWindow = side === windowSide;
      if (!isDoor && !isWindow) { addWall(roomWidth,wallH,thick,0,wallH/2,z); return; }
      const openingWidth = isDoor ? Math.min(doorWidth,roomWidth*.7) : Math.min(windowWidth,roomWidth*.7);
      const center = (isDoor ? doorOffset : windowOffset) * roomWidth;
      const left = Math.max(0,center-openingWidth/2), right = Math.min(roomWidth,center+openingWidth/2);
      addWall(left,wallH,thick,-roomWidth/2+left/2,wallH/2,z);
      addWall(roomWidth-right,wallH,thick,-roomWidth/2+(right+roomWidth)/2,wallH/2,z);
      if (isDoor) addWall(openingWidth,wallH-2.1,thick,-roomWidth/2+(left+right)/2,(wallH+2.1)/2,z);
      else {
        addWall(openingWidth,.9,thick,-roomWidth/2+(left+right)/2,.45,z);
        addWall(openingWidth,wallH-2.1,thick,-roomWidth/2+(left+right)/2,(wallH+2.1)/2,z);
      }
    };
    const addVerticalOpeningWall = (x:number, side:string) => {
      const isDoor = side === doorSide;
      const isWindow = side === windowSide;
      if (!isDoor && !isWindow) { addWall(thick,wallH,roomDepth,x,wallH/2,0); return; }
      const openingWidth = isDoor ? Math.min(doorWidth,roomDepth*.7) : Math.min(windowWidth,roomDepth*.7);
      const center = (isDoor ? doorOffset : windowOffset) * roomDepth;
      const near = Math.max(0,center-openingWidth/2), far = Math.min(roomDepth,center+openingWidth/2);
      addWall(thick,wallH,near,x,wallH/2,-roomDepth/2+near/2);
      addWall(thick,wallH,roomDepth-far,x,wallH/2,-roomDepth/2+(far+roomDepth)/2);
      if (isDoor) addWall(thick,wallH-2.1,openingWidth,x,(wallH+2.1)/2,-roomDepth/2+(near+far)/2);
      else {
        addWall(thick,.9,openingWidth,x,.45,-roomDepth/2+(near+far)/2);
        addWall(thick,wallH-2.1,openingWidth,x,(wallH+2.1)/2,-roomDepth/2+(near+far)/2);
      }
    };
    // Do not invent a rectangular perimeter when a source plan is present.
    if (!planLines.length && !wallSegments.length) {
      addHorizontalOpeningWall(-roomDepth/2,'north');
      addVerticalOpeningWall(-roomWidth/2,'west');
      addVerticalOpeningWall(roomWidth/2,'east');
      addHorizontalOpeningWall(roomDepth/2,'south');
    }
    // Add visible architectural details to the configured outer-wall openings.
    const frameMat=new THREE.MeshStandardMaterial({color:'#f7f3ec',roughness:.58});
    const glassMat=new THREE.MeshPhysicalMaterial({color:'#b9dce8',transparent:true,opacity:.34,roughness:.12,metalness:.08,side:THREE.DoubleSide});
    const openingBox=(w:number,h:number,d:number,x:number,y:number,z:number,material:THREE.Material)=>{
      const part=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),material);
      part.position.set(x,y,z);part.castShadow=true;part.receiveShadow=true;scene.add(part);return part;
    };
    const addOuterOpeningDetails=(side:'north'|'south'|'east'|'west')=>{
      const horizontal=side==='north'||side==='south';
      const isDoor=doorSide===side;
      const isWindow=!isDoor&&windowSide===side;
      if(!isDoor&&!isWindow)return;
      const span=horizontal?roomWidth:roomDepth;
      const width=Math.min(isDoor?doorWidth:windowWidth,span*.7);
      const center=-span/2+(isDoor?doorOffset:windowOffset)*span;
      const wall=horizontal?side==='north'?-roomDepth/2:roomDepth/2:side==='west'?-roomWidth/2:roomWidth/2;
      const zPlane=horizontal?wall:0,xPlane=horizontal?0:wall;
      const depth=horizontal?.055:.055;
      const put=(w:number,h:number,d:number,x:number,y:number,z:number,mat:THREE.Material)=>openingBox(w,h,d,x,y,z,mat);
      const frameWidth=.075;
      if(isDoor){
        const doorHeight=2.08;
        const panelWidth=Math.max(.25,width-.1);
        const offsetX=horizontal?center:wall,offsetZ=horizontal?wall:center;
        const jambOffset=width/2-frameWidth/2;
        for(const sign of [-1,1]){
          if(horizontal)put(frameWidth,doorHeight+.06,depth,center+sign*jambOffset,doorHeight/2,zPlane,frameMat);
          else put(depth,doorHeight+.06,frameWidth,xPlane,doorHeight/2,center+sign*jambOffset,frameMat);
        }
        if(horizontal)put(width,frameWidth,depth,center,doorHeight+frameWidth/2,zPlane,frameMat);
        else put(depth,frameWidth,width,xPlane,doorHeight+frameWidth/2,center,frameMat);
        const leaf=put(horizontal?panelWidth:depth,doorHeight,horizontal?depth:panelWidth,offsetX,doorHeight/2,offsetZ,doorMat);
        leaf.material=doorMat;
        // Two inset timber panels, three visible hinges and a metallic lever.
        const insetMat=new THREE.MeshStandardMaterial({color:'#b18b68',roughness:.68});
        const hingeMat=new THREE.MeshStandardMaterial({color:'#c6ad79',metalness:.68,roughness:.32});
        const face=side==='north'||side==='west'?1:-1;
        if(horizontal){
          const faceZ=zPlane+face*.052;
          for(const [y,h] of [[.62,.72],[1.55,.72]] as [number,number][]){
            put(panelWidth*.7,h,.018,center,y,faceZ,insetMat);
          }
          const hingeX=center-panelWidth*.43;
          for(const y of [.28,1.02,1.78])put(.055,.16,.035,hingeX,y,zPlane+face*.065,hingeMat);
          const knobX=center+panelWidth*.34;
          const knob= new THREE.Mesh(new THREE.SphereGeometry(.045,12,10),metalMat);knob.position.set(knobX,1.02,zPlane+face*.09);scene.add(knob);
          put(.11,.025,.025,knobX-.045,1.02,zPlane+face*.09,metalMat);
        }else{
          const faceX=xPlane+face*.052;
          for(const [y,h] of [[.62,.72],[1.55,.72]] as [number,number][]){
            put(.018,h,panelWidth*.7,faceX,y,center,insetMat);
          }
          const hingeZ=center-panelWidth*.43;
          for(const y of [.28,1.02,1.78])put(.035,.16,.055,xPlane+face*.065,y,hingeZ,hingeMat);
          const knobZ=center+panelWidth*.34;
          const knob=new THREE.Mesh(new THREE.SphereGeometry(.045,12,10),metalMat);knob.position.set(xPlane+face*.09,1.02,knobZ);scene.add(knob);
          put(.025,.025,.11,xPlane+face*.09,1.02,knobZ-.045,metalMat);
        }
      }else{
        const sillY=1.0,topY=2.12,midY=(sillY+topY)/2,glassH=topY-sillY;
        const face=side==='north'||side==='west'?1:-1;
        if(horizontal){
          put(width,glassH,.025,center,midY,zPlane,glassMat);
          put(width+.08,frameWidth,depth,center,sillY,zPlane,frameMat);
          put(width+.08,frameWidth,depth,center,topY,zPlane,frameMat);
          put(frameWidth,glassH,depth,center-width/2,midY,zPlane,frameMat);
          put(frameWidth,glassH,depth,center+width/2,midY,zPlane,frameMat);
          put(.045,glassH,.035,center,midY,zPlane,frameMat);
          // Projecting sill, slim upper casing and a metallic sash latch.
          put(width+.2,.075,.19,center,sillY-.075,zPlane+face*.045,frameMat);
          put(width+.12,.055,.105,center,topY+.065,zPlane+face*.035,frameMat);
          put(.035,.2,.045,center+width*.2,midY,zPlane+face*.075,metalMat);
          put(.09,.035,.055,center+width*.2,midY-.08,zPlane+face*.075,metalMat);
        }else{
          put(.025,glassH,width, xPlane,midY,center,glassMat);
          put(depth,frameWidth,width+.08,xPlane,sillY,center,frameMat);
          put(depth,frameWidth,width+.08,xPlane,topY,center,frameMat);
          put(depth,glassH,frameWidth,xPlane,midY,center-width/2,frameMat);
          put(depth,glassH,frameWidth,xPlane,midY,center+width/2,frameMat);
          put(.035,glassH,.045,xPlane,midY,center,frameMat);
          // Projecting sill, slim upper casing and a metallic sash latch.
          put(.19,.075,width+.2,xPlane+face*.045,sillY-.075,center,frameMat);
          put(.105,.055,width+.12,xPlane+face*.035,topY+.065,center,frameMat);
          put(.045,.2,.035,xPlane+face*.075,midY,center+width*.2,metalMat);
          put(.055,.035,.09,xPlane+face*.075,midY-.08,center+width*.2,metalMat);
        }
      }
    };
    if (!planLines.length && !wallSegments.length) (['north','south','east','west'] as const).forEach(addOuterOpeningDetails);
    if (wallSegments.length) {
      // Render the complete vector wall graph, retaining diagonal and angled walls.
      const mapX=(value:number)=>THREE.MathUtils.clamp((value-planBounds.left)/(planBounds.right-planBounds.left),0,1);
      const mapZ=(value:number)=>THREE.MathUtils.clamp((value-planBounds.top)/(planBounds.bottom-planBounds.top),0,1);
      const addWallPiece=(x1:number,z1:number,x2:number,z2:number,thickness:number,baseY=0,height=wallH)=>{
        const dx=x2-x1,dz=z2-z1,length=Math.hypot(dx,dz);
        if(length<.035||height<.05)return;
        const mesh=new THREE.Mesh(new THREE.BoxGeometry(length,height,thickness),wallMat);
        mesh.position.set((x1+x2)/2,baseY+height/2,(z1+z2)/2);
        mesh.rotation.y=Math.atan2(-dz,dx);
        mesh.castShadow=true;mesh.receiveShadow=true;scene.add(mesh);
      };
      const openingGlass=new THREE.MeshPhysicalMaterial({color:'#b9dce8',transparent:true,opacity:.48,roughness:.12,metalness:.04,side:THREE.DoubleSide});
      for(let segmentIndex=0;segmentIndex<wallSegments.length;segmentIndex++){
        const segment=wallSegments[segmentIndex];
        const x1=-roomWidth/2+mapX(segment.x1)*roomWidth;
        const x2=-roomWidth/2+mapX(segment.x2)*roomWidth;
        const z1=-roomDepth/2+mapZ(segment.y1)*roomDepth;
        const z2=-roomDepth/2+mapZ(segment.y2)*roomDepth;
        const dx=x2-x1,dz=z2-z1,length=Math.hypot(dx,dz);
        if(length<.08)continue;
        const thickness=THREE.MathUtils.clamp(
          segment.thickness/Math.max(planBounds.right-planBounds.left,1e-6)*roomWidth,
          .065,.22
        );
        const horizontal=Math.abs(segment.y2-segment.y1)<=Math.abs(segment.x2-segment.x1);
        const sourceStart=horizontal?Math.min(segment.x1,segment.x2):Math.min(segment.y1,segment.y2);
        const sourceEnd=horizontal?Math.max(segment.x1,segment.x2):Math.max(segment.y1,segment.y2);
        const cuts=openingCandidates
          .filter(candidate=>candidate.hosted===true&&candidate.hostWallIndex===segmentIndex&&candidate.axis===(horizontal?'horizontal':'vertical'))
          .map(candidate=>({
            start:THREE.MathUtils.clamp((candidate.start-sourceStart)/Math.max(1e-6,sourceEnd-sourceStart),0,1),
            end:THREE.MathUtils.clamp((candidate.end-sourceStart)/Math.max(1e-6,sourceEnd-sourceStart),0,1),
            kind:candidate.kind??'door' as 'door'|'window',
          }))
          .filter(cut=>cut.end-cut.start>.015)
          .sort((a,b)=>a.start-b.start);
        const pointAt=(t:number)=>({x:x1+dx*t,z:z1+dz*t});
        const addRange=(start:number,end:number,baseY=0,height=wallH)=>{
          if(end-start<.004)return;
          const a=pointAt(start),b=pointAt(end);
          addWallPiece(a.x,a.z,b.x,b.z,thickness,baseY,height);
        };
        let cursor=0;
        for(const cut of cuts){
          const start=Math.max(cursor,cut.start),end=Math.max(start,cut.end);
          if(start-cursor>.004)addRange(cursor,start);
          if(end-start>.004){
            if(cut.kind==='window'){
              addRange(start,end,0,.9);
              addRange(start,end,2.1,Math.max(.05,wallH-2.1));
              const a=pointAt(start),b=pointAt(end),center={x:(a.x+b.x)/2,z:(a.z+b.z)/2};
              const pane=new THREE.Mesh(new THREE.BoxGeometry(Math.hypot(b.x-a.x,b.z-a.z),1.05,.035),openingGlass);
              pane.position.set(center.x,1.48,center.z);
              pane.rotation.y=Math.atan2(-(b.z-a.z),b.x-a.x);
              pane.castShadow=false;scene.add(pane);
            }else{
              addRange(start,end,2.1,Math.max(.05,wallH-2.1));
            }
          }
          cursor=Math.max(cursor,end);
        }
        if(cursor<1)addRange(cursor,1);
      }
    } else if (planLines.length) {
      // Backward-compatible renderer for older heuristic analyses.
      const mapX=(value:number)=>THREE.MathUtils.clamp((value-planBounds.left)/(planBounds.right-planBounds.left),0,1);
      const mapZ=(value:number)=>THREE.MathUtils.clamp((value-planBounds.top)/(planBounds.bottom-planBounds.top),0,1);
      for(const line of planLines){
        if(line.axis==='horizontal'){
          const start=mapX(line.start),end=mapX(line.end),position=mapZ(line.position);
          const length=(end-start)*roomWidth;if(length<.12)continue;
          addWall(length,wallH,.13,-roomWidth/2+(start+end)*.5*roomWidth,wallH/2,-roomDepth/2+position*roomDepth);
        }else{
          const start=mapZ(line.start),end=mapZ(line.end),position=mapX(line.position);
          const length=(end-start)*roomDepth;if(length<.12)continue;
          addWall(.13,wallH,length,-roomWidth/2+position*roomWidth,wallH/2,-roomDepth/2+(start+end)*.5*roomDepth);
        }
      }
    }

    if (styleMode === 'furnished') {
      const furniture = (w:number,h:number,d:number,x:number,y:number,z:number,color:string) => {
        const safeW=Math.max(.18,Math.min(w,roomWidth-.3));
        const safeD=Math.max(.18,Math.min(d,roomDepth-.3));
        const safeX=THREE.MathUtils.clamp(x,-roomWidth/2+safeW/2+.08,roomWidth/2-safeW/2-.08);
        const safeZ=THREE.MathUtils.clamp(z,-roomDepth/2+safeD/2+.08,roomDepth/2-safeD/2-.08);
        const m = new THREE.Mesh(new THREE.BoxGeometry(safeW,h,safeD), new THREE.MeshStandardMaterial({color, roughness:.78}));
        m.position.set(safeX,y,safeZ); m.castShadow = true; m.receiveShadow = true; scene.add(m);
      };
      // If no room zones exist yet, use a compact starter arrangement scaled to the floor.
      if(rooms.length===0){
        furniture(Math.min(2.1,roomWidth*.32),.42,Math.min(.85,roomDepth*.14),-roomWidth*.22,.28,-roomDepth*.2,'#9b8068');
        furniture(Math.min(1.5,roomWidth*.24),.55,Math.min(1.25,roomDepth*.22),roomWidth*.2,.36,-roomDepth*.2,'#d8c9b4');
        furniture(Math.min(1.1,roomWidth*.18),.75,.5,-roomWidth*.22,.38,roomDepth*.22,'#b8a18a');
      }
      // Room presets scale with each zone and keep every object inside its assigned room.
      for(const room of rooms){
        const rw=Math.max(.5,Math.min(room.width,roomWidth)),rd=Math.max(.5,Math.min(room.depth,roomDepth));
        const left=Math.max(-roomWidth/2,room.x-rw/2),right=Math.min(roomWidth/2,room.x+rw/2);
        const back=Math.max(-roomDepth/2,room.z-rd/2),front=Math.min(roomDepth/2,room.z+rd/2);
        const cx=(left+right)/2,cz=(back+front)/2,usableW=Math.max(.45,right-left-.24),usableD=Math.max(.45,front-back-.24);
        const fit=(v:number,limit:number,min=.18)=>Math.max(Math.min(min,limit),Math.min(v,limit));
        const place=(w:number,h:number,d:number,dx:number,dz:number,color:string)=>{
          const fw=fit(w,usableW),fd=fit(d,usableD);
          let x=THREE.MathUtils.clamp(cx+dx,left+.12+fw/2,right-.12-fw/2);
          let z=THREE.MathUtils.clamp(cz+dz,back+.12+fd/2,front-.12-fd/2);
          // If this zone touches an exterior opening wall, keep its furniture clear of the opening span.
          const openingCenter=(side:string,offset:number)=>{
            const span=side==='north'||side==='south'?roomWidth:roomDepth;
            return -span/2+offset*span;
          };
          const clearOpening=(side:'north'|'south'|'east'|'west',center:number,openingWidth:number)=>{
            const touches=side==='north'?back<=-roomDepth/2+.2:
              side==='south'?front>=roomDepth/2-.2:
              side==='west'?left<=-roomWidth/2+.2:right>=roomWidth/2-.2;
            if(!touches)return;
            if(side==='north'||side==='south'){
              const half=fw/2,required=openingWidth/2+half+.18;
              if(Math.abs(x-center)<required){
                const direction=x>=center?1:-1;
                const shifted=THREE.MathUtils.clamp(center+direction*required,left+.12+half,right-.12-half);
                if(Math.abs(shifted-center)>=required-.02)x=shifted;
              }
            }else{
              const half=fd/2,required=openingWidth/2+half+.18;
              if(Math.abs(z-center)<required){
                const direction=z>=center?1:-1;
                const shifted=THREE.MathUtils.clamp(center+direction*required,back+.12+half,front-.12-half);
                if(Math.abs(shifted-center)>=required-.02)z=shifted;
              }
            }
          };
          clearOpening(doorSide as 'north'|'south'|'east'|'west',openingCenter(doorSide,doorOffset),doorWidth);
          clearOpening(windowSide as 'north'|'south'|'east'|'west',openingCenter(windowSide,windowOffset),windowWidth);
          furniture(fw,h,fd,x,h/2,z,color);
        };
        const roomType=room.type??inferRoomType(room.name);
        if(roomType==='bedroom'){
          const bw=fit(Math.min(1.8,usableW*.62),usableW),bd=fit(Math.min(2,usableD*.62),usableD);
          place(bw,.32,bd,0,-usableD*.08,'#d7c2aa');
          place(Math.min(.42,usableW*.22),.42,Math.min(.42,usableD*.22),-usableW*.34,-usableD*.32,'#9c826a');
        }else if(roomType==='living'){
          place(Math.min(2,usableW*.68),.42,Math.min(.78,usableD*.3),0,-usableD*.22,'#9b8068');
          place(Math.min(1,usableW*.42),.22,Math.min(.48,usableD*.2),0,usableD*.3,'#d0b99d');
          // Add a compact TV console and a separate upright screen opposite the sofa.
          const tvWidth=Math.max(.45,Math.min(1.35,usableW*.58)),tvZ=front-.2;
          place(tvWidth,.48,.32,0,usableD*.39,'#a58b70');
          const screen=new THREE.Mesh(new THREE.BoxGeometry(tvWidth*.94,.76,.075),new THREE.MeshStandardMaterial({color:'#171d24',roughness:.32,metalness:.18}));
          screen.position.set(cx,1.22,THREE.MathUtils.clamp(tvZ,back+.16,front-.12));screen.castShadow=true;scene.add(screen);
          const display=new THREE.Mesh(new THREE.BoxGeometry(tvWidth*.88,.66,.012),new THREE.MeshStandardMaterial({color:'#263d4c',emissive:'#101c27',emissiveIntensity:.22,roughness:.2,metalness:.12}));
          display.position.set(cx,1.23,screen.position.z+.044);scene.add(display);
          const statusLight=new THREE.Mesh(new THREE.BoxGeometry(.045,.012,.008),new THREE.MeshStandardMaterial({color:'#8ac8dc',emissive:'#3d91b2',emissiveIntensity:.45}));
          statusLight.position.set(cx,screen.position.y-.365,screen.position.z+.045);scene.add(statusLight);
        }else if(roomType==='dining'){
          place(Math.min(1.45,usableW*.58),.76,Math.min(.82,usableD*.42),0,0,'#a98562');
          const chairW=fit(.28,usableW*.24),chairD=fit(.28,usableD*.24);
          for(const dx of [-usableW*.32,usableW*.32])for(const dz of [-usableD*.32,usableD*.32])place(chairW,.46,chairD,dx,dz,'#8b7764');
        }else if(roomType==='kitchen'){
          place(Math.min(1.8,usableW*.72),.9,Math.min(.55,usableD*.3),0,0,'#b8a18a');
        }else if(roomType==='bathroom'){
          place(Math.min(.8,usableW*.4),.75,Math.min(.48,usableD*.3),-usableW*.2,-usableD*.18,'#e8ecee');
          place(Math.min(.62,usableW*.34),.08,Math.min(.62,usableD*.34),usableW*.2,usableD*.2,'#b9d4dc');
        }else if(roomType==='study'){
          place(Math.min(1.2,usableW*.55),.75,Math.min(.55,usableD*.3),0,-usableD*.18,'#a98562');
          place(Math.min(.42,usableW*.24),.45,Math.min(.42,usableD*.24),0,usableD*.28,'#8b7764');
        }
      }
    }

    const furnitureMeshes:THREE.Mesh[]=[];
    if(styleMode==='furnished'){
      for(const item of furnitureItems){
        const bathroomFixture=item.kind==='box'&&['馬桶','洗手台','淋浴區'].some(label=>item.name.includes(label));
        const material=new THREE.MeshStandardMaterial({color:item.color,roughness:.78,transparent:bathroomFixture,opacity:bathroomFixture?.06:1,depthWrite:!bathroomFixture});
        const mesh=new THREE.Mesh(new THREE.BoxGeometry(item.width,item.height,item.depth),material);
        mesh.position.set(item.x,item.height/2,item.z);mesh.rotation.y=item.rotation*Math.PI/180;mesh.castShadow=true;mesh.receiveShadow=true;mesh.userData.furnitureId=item.id;mesh.userData.width=item.width;mesh.userData.depth=item.depth;mesh.userData.rotation=item.rotation;scene.add(mesh);
        const addDetail=(w:number,h:number,d:number,x:number,y:number,z:number,color:string)=>{
          const detail=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),new THREE.MeshStandardMaterial({color,roughness:.72}));
          detail.position.set(x,y,z);detail.castShadow=true;detail.receiveShadow=true;mesh.add(detail);
        };
        const kind=item.kind??'box',w=item.width,d=item.depth,h=item.height;
        const addSphere=(radius:number,x:number,y:number,z:number,color:string)=>{
          const detail=new THREE.Mesh(new THREE.SphereGeometry(radius,12,10),new THREE.MeshStandardMaterial({color,roughness:.82}));
          detail.position.set(x,y,z);detail.castShadow=true;detail.receiveShadow=true;mesh.add(detail);
        };
        const addCylinder=(radiusTop:number,radiusBottom:number,height:number,x:number,y:number,z:number,color:string)=>{
          const detail=new THREE.Mesh(new THREE.CylinderGeometry(radiusTop,radiusBottom,height,20),new THREE.MeshStandardMaterial({color,roughness:.65}));
          detail.position.set(x,y,z);detail.castShadow=true;detail.receiveShadow=true;mesh.add(detail);
        };
        if(kind==='bed'){
          // Layered mattress, duvet, folded throw, pillows, upholstered headboard and short feet.
          addDetail(w*.96,.075,d*.88,0,h*.48,0,'#f4eee5');
          addDetail(w*.92,.045,d*.57,0,h*.57,d*.12,'#e5d9c9');
          addDetail(w*.92,.035,d*.22,0,h*.61,d*.36,'#b99b7b');
          addDetail(w*.34,.105,d*.19,-w*.25,h*.64,-d*.29,'#ffffff');
          addDetail(w*.34,.105,d*.19,w*.25,h*.64,-d*.29,'#ffffff');
          // Subtle duvet channels and folded edge add depth without changing the bed footprint.
          for(const x of [-w*.28,0,w*.28])addDetail(.012,.008,d*.43,x,h*.598,d*.08,'#c9b9a6');
          addDetail(w*.98,h*.72,.095,0,h*.42,-d*.455,'#8b6b50');
          addDetail(w*.78,h*.24,.018,0,h*.61,-d*.405,'#b99a7c');
          for(const x of [-w*.42,w*.42])for(const z of [-d*.4,d*.4])addDetail(.075,.12,.075,x,-h*.43,z,'#654b38');
          addDetail(w*.9,.035,.045,0,-h*.36,d*.455,'#6f523d');
        }else if(kind==='sofa'){
          // Separate back cushions and seat pads create a softer, recognizable silhouette.
          addDetail(w*.94,h*.72,.14,0,h*.08,-d*.39,'#806b5b');
          for(const x of [-w*.31,0,w*.31]){
            addDetail(w*.29,.18,d*.58,x,h*.31,d*.06,'#c0a58d');
            addDetail(w*.27,.28,.12,x,h*.12,-d*.31,'#b49a82');
          }
          addDetail(.16,h*.58,d*.88,-w*.43,h*.02,0,'#725d50');
          addDetail(.16,h*.58,d*.88,w*.43,h*.02,0,'#725d50');
        }else if(kind==='dining-table'||kind==='desk'){
          const legH=Math.max(.08,h*.82),legW=Math.min(.09,w*.1),legD=Math.min(.09,d*.14);
          for(const x of [-w*.42,w*.42])for(const z of [-d*.38,d*.38])addDetail(legW,legH,legD,x,-h*.08,z,'#765b43');
          addDetail(w*.96,.045,d*.96,0,h*.47,0,'#d0b08b');
        }else if(kind==='chair'){
          addDetail(w*.9,.08,d*.88,0,-h*.08,d*.02,'#b99a78');
          addDetail(w*.9,h*.58,.09,0,h*.23,-d*.42,'#765f4d');
          // Side rails and arm caps make the chair silhouette read clearly from above and at eye level.
          addDetail(.075,h*.42,d*.72,-w*.42,h*.02,0,'#765f4d');
          addDetail(.075,h*.42,d*.72,w*.42,h*.02,0,'#765f4d');
          addDetail(.1,.045,d*.72,-w*.42,h*.25,0,'#9b8068');
          addDetail(.1,.045,d*.72,w*.42,h*.25,0,'#9b8068');
          for(const x of [-w*.36,w*.36])for(const z of [-d*.34,d*.34])addDetail(.045,h*.38,.045,x,-h*.3,z,'#765b43');
        }else if(kind==='wardrobe'){
          addDetail(w*.94,h*.82,.035,0,0,d*.51,'#dfd0bd');
          addDetail(.025,h*.82,.045,0,0,d*.545,'#a58b70');
          for(const x of [-w*.22,w*.22]){
            addDetail(.035,.22,.045,x,h*.02,d*.565,'#8b735d');
            addDetail(.018,.12,.035,x,h*.02,d*.59,'#d9c4a8');
          }
          addDetail(w*.88,.018,.035,0,-h*.2,d*.55,'#a58b70');
          addDetail(w*.88,.018,.035,0,-h*.42,d*.55,'#a58b70');
        }else if(kind==='tv-cabinet'){
          // Finished console top, three front storage bays, drawer seams and discreet pulls.
          addDetail(w*.98,.055,d*.98,0,h*.48,0,'#d4bea4');
          for(const x of [-w*.31,0,w*.31]){
            addDetail(w*.28,h*.62,.035,x,-h*.02,d*.515,'#b99b7c');
            addDetail(w*.22,.012,.018,x,-h*.02,d*.538,'#8d735b');
            addDetail(.075,.025,.035,x,h*.02,d*.55,'#d8c5ad');
          }
          addDetail(w*.94,.025,.035,0,-h*.4,d*.52,'#8d735b');
          for(const x of [-w*.38,w*.38])addDetail(.06,.12,.07,x,-h*.43,d*.32,'#6f5b4a');
        }else if(kind==='kitchen-counter'){
          // Countertop, cabinet doors, drawer fronts, sink and a simple raised faucet.
          addDetail(w*.98,.065,d*.98,0,h*.48,0,'#e7e5df');
          const bays=Math.max(2,Math.min(4,Math.round(w/0.55)));
          for(let i=0;i<bays;i++){
            const x=-w*.42+(w*.84*(i+.5)/bays);
            const panelW=w*.78/bays;
            addDetail(panelW,h*.56,.035,x,-h*.12,d*.515,'#d7c9b8');
            addDetail(.012,h*.5,.018,x,-h*.12,d*.538,'#a99a88');
            addDetail(.075,.018,.025,x+panelW*.28,h*.02,d*.55,'#777f84');
          }
          addDetail(w*.98,.025,.04,0,-h*.43,d*.52,'#b6a48e');
          // Recessed sink and tap on the worktop.
          addDetail(w*.28,.012,d*.28,-w*.2,h*.525,0,'#6f7c82');
          addDetail(w*.22,.014,d*.22,-w*.2,h*.535,0,'#aeb8bb');
          addDetail(.035,.16,.035,-w*.2,h*.62,-d*.12,'#9ba5a8');
          addDetail(.16,.035,.035,-w*.2,h*.69,-d*.2,'#9ba5a8');
          // Two-burner hob on the opposite side.
          addDetail(w*.28,.018,d*.25,w*.25,h*.53,0,'#333b40');
          for(const x of [w*.19,w*.31])addCylinder(.055,.055,.012,x,h*.548,-d*.02,'#aeb4b6');
        }else if(kind==='box'&&item.name.includes('馬桶')){
          // Compact ceramic toilet: pedestal, oval bowl, seat ring and cistern.
          addCylinder(w*.25,w*.3,h*.38,0,-h*.22,-d*.04,'#e8edef');
          const bowl=new THREE.Mesh(new THREE.SphereGeometry(1,20,14),new THREE.MeshStandardMaterial({color:'#f7f8f8',roughness:.28}));
          bowl.scale.set(w*.49,h*.19,d*.42);bowl.position.set(0,h*.02,d*.12);mesh.add(bowl);
          addDetail(w*.76,.035,d*.72,0,h*.18,-d*.22,'#f4f6f6');
          addDetail(w*.7,h*.36,d*.18,0,h*.29,-d*.38,'#e9eeee');
          addDetail(w*.56,.018,d*.13,0,h*.48,-d*.38,'#cbd4d7');
        }else if(kind==='box'&&item.name.includes('洗手台')){
          // Vanity cabinet with ceramic basin, mixer tap and visible drain.
          addDetail(w*.94,h*.68,d*.88,0,-h*.12,0,'#c7b8a6');
          addDetail(w*1.02,.075,d*1.02,0,h*.34,0,'#f2f4f4');
          addDetail(w*.58,.025,d*.58,0,h*.405,d*.02,'#d8e1e3');
          addDetail(w*.12,.012,d*.12,0,h*.423,d*.02,'#87969b');
          addCylinder(.018,.018,h*.17,0,h*.52,-d*.28,'#9ba8ad');
          addCylinder(.045,.045,.025,0,h*.6,-d*.28,'#aeb9bd');
        }else if(kind==='box'&&item.name.includes('淋浴區')){
          // Shower pan, slim framed glass screen and shower hardware.
          addDetail(w,.035,d,0,-h*.46,0,'#b9d4df');
          addDetail(w*.035,h*1.9,.025,-w*.46,h*.95,d*.05,'#9baeb5');
          addDetail(.018,h*1.9,.025,-w*.46,h*.95,-d*.48,'#9baeb5');
          // Fixed glass screen stops short to leave a clear walk-in shower entry on the right.
          addDetail(w*.58,h*1.86,.012,-w*.17,h*.93,-d*.48,'#b8d5df');
          addDetail(.018,h*1.86,.025,-w*.46,h*.93,-d*.48,'#9baeb5');
          addDetail(.018,h*1.86,.025,w*.12,h*.93,-d*.48,'#9baeb5');
          addCylinder(.025,.025,h*.55,w*.32,h*.65,d*.3,'#8b9ba1');
          addDetail(.22,.025,.035,w*.32,h*.9,d*.3,'#a9b7bc');
        }else if(kind==='fridge'){
          // Freestanding refrigerator with split doors, freezer seam and recessed handles.
          addDetail(w*.96,h*.98,d*.94,0,0,0,'#d9dfe1');
          addDetail(w*.9,h*.45,.018,-w*.02,h*.25,d*.49,'#edf0f1');
          addDetail(w*.9,h*.43,.018,-w*.02,-h*.24,d*.49,'#c9d1d4');
          addDetail(.012,h*.92,.025,w*.02,0,d*.505,'#8d999e');
          addDetail(.035,h*.18,.035,w*.34,h*.2,d*.53,'#7d898e');
          addDetail(.035,h*.14,.035,w*.34,-h*.27,d*.53,'#7d898e');
        }else if(kind==='curtain'){
          addDetail(w*.98,.055,d*.7,0,h*.48,0,'#8b7966');
          const folds= Math.max(5,Math.min(13,Math.round(w*6)));
          for(let i=0;i<folds;i++){const x=-w*.44+(w*.88*i/Math.max(1,folds-1));addDetail(w*.055,h*.9,d*.55,x,0,0,i%2?'#e6dfd4':'#c9c0b4');}
        }else if(kind==='ceiling-light'){
          addCylinder(.16,.2,.07,0,h*.1,0,'#f4edda');
          addCylinder(.09,.09,.04,0,h*.34,0,'#fff8df');
          addSphere(.07,0,h*.15,0,'#fff4c8');
        }else if(kind==='plant'){
          addCylinder(.16,.21,.28,0,-h*.36,0,'#a66f50');
          addCylinder(.025,.035,h*.55,0,h*.02,0,'#557b4e');
          addSphere(.2,0,h*.28,0,'#4f8757');
          addSphere(.15,-w*.2,h*.2,d*.05,'#6d9c62');
          addSphere(.16,w*.19,h*.18,-d*.04,'#3f754c');
          addSphere(.13,w*.04,h*.43,d*.03,'#78a86c');
        }else if(kind==='tv-screen'){
          // Independent flat-screen television: bezel, glass panel, lower status light and stand.
          addDetail(w*.97,h*.9,.025,0,0,d*.53,'#15191e');
          addDetail(w*.91,h*.82,.012,0,h*.015,d*.55,'#26323c');
          addDetail(w*.08,.025,.018,0,-h*.465,d*.56,'#aeb8bd');
          addDetail(.055,h*.12,.055,0,-h*.53,0,'#414950');
          addDetail(w*.34,.035,d*.48,0,-h*.61,0,'#343b42');
        }
        if(kind==='ceiling-light'){
          mesh.position.y=wallH-.16;
          const glow=new THREE.PointLight('#fff0c9',1.05,5.5,1.7);
          glow.position.set(item.x,wallH-.28,item.z);glow.castShadow=false;scene.add(glow);
        }
        furnitureMeshes.push(mesh);
      }
    }

    if (!ceiling) {
      // open-top dollhouse view
    } else {
      const roof = new THREE.Mesh(new THREE.BoxGeometry(roomWidth, .12, roomDepth), new THREE.MeshStandardMaterial({color:'#ffffff', transparent:true, opacity:.18}));
      roof.position.y = wallH + .02; scene.add(roof);
    }

    const target = new THREE.Vector3(focusRoom?.x ?? 0, 1, focusRoom?.z ?? 0);
    let dragging = false, lastX = 0, lastY = 0, azimuth = cameraPreset==='front'?0:cameraPreset==='side'?Math.PI/2:Math.PI/4, elevation = cameraPreset==='top'?1.48:.55, distance = Math.max(roomWidth,roomDepth)*1.65;
    let walkYaw = 0, walkPitch = 0;
    const raycaster=new THREE.Raycaster(),pointer=new THREE.Vector2(),dragPlane=new THREE.Plane(new THREE.Vector3(0,1,0),0);
    let movingFurniture:THREE.Mesh|null=null, furnitureOffset=new THREE.Vector3(), furnitureStart:{x:number;z:number}|null=null;
    const pointerPosition=(e:PointerEvent)=>{const rect=renderer.domElement.getBoundingClientRect();pointer.set(((e.clientX-rect.left)/rect.width)*2-1,-((e.clientY-rect.top)/rect.height)*2+1);raycaster.setFromCamera(pointer,camera);};
    const furnitureHit=(e:PointerEvent)=>{pointerPosition(e);return raycaster.intersectObjects(furnitureMeshes,false)[0]??null;};
    const updateCamera = () => {
      if (view === 'walk') {
        camera.position.set(focusRoom?.x ?? 0, 1.65, THREE.MathUtils.clamp((focusRoom?.z ?? 0) + Math.min(1.2, (focusRoom?.depth ?? roomDepth) * .28), -roomDepth/2 + .5, roomDepth/2 - .5));
        camera.rotation.order = 'YXZ';
        camera.rotation.set(walkPitch, walkYaw, 0);
      } else {
        camera.position.set(target.x + Math.sin(azimuth)*distance*Math.cos(elevation), target.y + distance*Math.sin(elevation), target.z + Math.cos(azimuth)*distance*Math.cos(elevation));
        camera.lookAt(target);
      }
    };
    updateCamera();
    const activePointers=new Map<number,{x:number;y:number}>();
    let pinchStartDistance=0,pinchStartZoom=distance;
    const pointerGap=()=>{const points=[...activePointers.values()];return points.length<2?0:Math.hypot(points[0].x-points[1].x,points[0].y-points[1].y);};
    const down = (e: PointerEvent) => {
      activePointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
      if(activePointers.size>1){
        if(view==='dollhouse'){pinchStartDistance=pointerGap();pinchStartZoom=distance;dragging=false;movingFurniture=null;furnitureStart=null;}
        renderer.domElement.setPointerCapture(e.pointerId);return;
      }
      const hit=styleMode==='furnished'&&view==='dollhouse'?furnitureHit(e):null;
      if(hit?.object instanceof THREE.Mesh){
        movingFurniture=hit.object;furnitureStart={x:movingFurniture.position.x,z:movingFurniture.position.z};
        const point=new THREE.Vector3();raycaster.ray.intersectPlane(dragPlane,point);
        furnitureOffset.set(movingFurniture.position.x-point.x,0,movingFurniture.position.z-point.z);
        renderer.domElement.setPointerCapture(e.pointerId);return;
      }
      dragging = true; lastX=e.clientX; lastY=e.clientY; renderer.domElement.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if(activePointers.has(e.pointerId))activePointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
      if(activePointers.size>1){
        if(view==='dollhouse'&&pinchStartDistance>0){
          const currentGap=pointerGap();
          distance=THREE.MathUtils.clamp(pinchStartZoom+(pinchStartDistance-currentGap)*.025,Math.max(roomWidth,roomDepth)*.75,Math.max(roomWidth,roomDepth)*3.2);
          updateCamera();
        }
        return;
      }
      if(movingFurniture){
        pointerPosition(e);const point=new THREE.Vector3();
        if(raycaster.ray.intersectPlane(dragPlane,point)){
          const width=Number(movingFurniture.userData.width)||1,depth=Number(movingFurniture.userData.depth)||1;
          const angle=Number(movingFurniture.userData.rotation||0)*Math.PI/180;
          const halfX=(Math.abs(Math.cos(angle))*width+Math.abs(Math.sin(angle))*depth)/2;
          const halfZ=(Math.abs(Math.sin(angle))*width+Math.abs(Math.cos(angle))*depth)/2;
          const snap=(value:number)=>Math.round(value/.1)*.1;
          const minX=-roomWidth/2+halfX,maxX=roomWidth/2-halfX;
          const minZ=-roomDepth/2+halfZ,maxZ=roomDepth/2-halfZ;
          if(minX>maxX||minZ>maxZ)return;
          let nextX=THREE.MathUtils.clamp(snap(point.x+furnitureOffset.x),minX,maxX);
          let nextZ=THREE.MathUtils.clamp(snap(point.z+furnitureOffset.z),minZ,maxZ);
          // Snap gently to room boundaries for clean, flush placement.
          const edgeSnap=(value:number,low:number,high:number)=>Math.abs(value-low)<.14?low:Math.abs(value-high)<.14?high:value;
          nextX=edgeSnap(nextX,minX,maxX);nextZ=edgeSnap(nextZ,minZ,maxZ);
          // Snap furniture flush to the nearest edge of a defined room zone.
          let roomSnapX=nextX,roomSnapZ=nextZ,roomSnapDistance=.18;
          for(const room of rooms){
            const rw=Math.min(room.width,roomWidth),rd=Math.min(room.depth,roomDepth);
            const rx=THREE.MathUtils.clamp(room.x,-roomWidth/2+rw/2,roomWidth/2-rw/2);
            const rz=THREE.MathUtils.clamp(room.z,-roomDepth/2+rd/2,roomDepth/2-rd/2);
            const left=rx-rw/2,right=rx+rw/2,top=rz-rd/2,bottom=rz+rd/2;
            const overlapsZ=nextZ+halfZ>top+.04&&nextZ-halfZ<bottom-.04;
            const overlapsX=nextX+halfX>left+.04&&nextX-halfX<right-.04;
            if(overlapsZ){
              for(const candidate of [left-halfX,left+halfX,right-halfX,right+halfX]){
                const distance=Math.abs(candidate-nextX);
                if(distance<roomSnapDistance&&candidate>=minX&&candidate<=maxX){roomSnapX=candidate;roomSnapDistance=distance;}
              }
            }
            if(overlapsX){
              for(const candidate of [top-halfZ,top+halfZ,bottom-halfZ,bottom+halfZ]){
                const distance=Math.abs(candidate-nextZ);
                if(distance<roomSnapDistance&&candidate>=minZ&&candidate<=maxZ){roomSnapZ=candidate;roomSnapDistance=distance;}
              }
            }
          }
          nextX=roomSnapX;nextZ=roomSnapZ;
          // Snap beside another editable item when the perpendicular ranges overlap.
          let bestX=nextX,bestZ=nextZ,bestDistance=.14;
          for(const other of furnitureMeshes){
            if(other===movingFurniture)continue;
            const ow=Number(other.userData.width)||1,od=Number(other.userData.depth)||1;
            const oa=Number(other.userData.rotation||0)*Math.PI/180;
            const ohx=(Math.abs(Math.cos(oa))*ow+Math.abs(Math.sin(oa))*od)/2;
            const ohz=(Math.abs(Math.sin(oa))*ow+Math.abs(Math.cos(oa))*od)/2;
            if(Math.abs(nextZ-other.position.z)<halfZ+ohz){
              for(const candidate of [other.position.x-halfX-ohx,other.position.x+halfX+ohx]){
                const distance=Math.abs(candidate-nextX);
                if(distance<bestDistance&&candidate>=minX&&candidate<=maxX){bestX=candidate;bestDistance=distance;}
              }
            }
            if(Math.abs(nextX-other.position.x)<halfX+ohx){
              for(const candidate of [other.position.z-halfZ-ohz,other.position.z+halfZ+ohz]){
                const distance=Math.abs(candidate-nextZ);
                if(distance<bestDistance&&candidate>=minZ&&candidate<=maxZ){bestZ=candidate;bestDistance=distance;}
              }
            }
          }
          nextX=bestX;nextZ=bestZ;
          // Keep a clear approach zone in front of the configured entrance door.
          const doorCenter=(doorSide==='north'||doorSide==='south')
            ?-roomWidth/2+doorOffset*roomWidth
            :-roomDepth/2+doorOffset*roomDepth;
          const doorBlocked=(()=>{
            const clearance=1.05,margin=.12;
            if(doorSide==='north'||doorSide==='south'){
              const along=Math.abs(nextX-doorCenter)<doorWidth/2+halfX+margin;
              const inward=doorSide==='north'
                ?nextZ-halfZ < -roomDepth/2+clearance && nextZ+halfZ > -roomDepth/2
                :nextZ+halfZ > roomDepth/2-clearance && nextZ-halfZ < roomDepth/2;
              return along&&inward;
            }
            const along=Math.abs(nextZ-doorCenter)<doorWidth/2+halfZ+margin;
            const inward=doorSide==='west'
              ?nextX-halfX < -roomWidth/2+clearance && nextX+halfX > -roomWidth/2
              :nextX+halfX > roomWidth/2-clearance && nextX-halfX < roomWidth/2;
            return along&&inward;
          })();
          const overlaps=furnitureMeshes.some(other=>{
            if(other===movingFurniture)return false;
            const ow=Number(other.userData.width)||1,od=Number(other.userData.depth)||1;
            const oa=Number(other.userData.rotation||0)*Math.PI/180;
            const ohx=(Math.abs(Math.cos(oa))*ow+Math.abs(Math.sin(oa))*od)/2;
            const ohz=(Math.abs(Math.sin(oa))*ow+Math.abs(Math.cos(oa))*od)/2;
            return Math.abs(nextX-other.position.x)<halfX+ohx-.04&&Math.abs(nextZ-other.position.z)<halfZ+ohz-.04;
          });
          if(!overlaps&&!doorBlocked){movingFurniture.position.x=nextX;movingFurniture.position.z=nextZ;}
        }return;
      }
      if (!dragging) return;
      const dx=e.clientX-lastX, dy=e.clientY-lastY;
      if (view === 'walk') {
        walkYaw -= dx*.006;
        walkPitch = THREE.MathUtils.clamp(walkPitch-dy*.004,-1.15,1.15);
        camera.rotation.set(walkPitch,walkYaw,0);
      } else {
        azimuth -= dx*.008;
        elevation = THREE.MathUtils.clamp(elevation+dy*.006,.12,1.35);
        updateCamera();
      }
      lastX=e.clientX; lastY=e.clientY;
    };
    const up = (e:PointerEvent) => { activePointers.delete(e.pointerId);if(movingFurniture&&furnitureStart){const id=String(movingFurniture.userData.furnitureId);furnitureMoveRef.current(id,movingFurniture.position.x,movingFurniture.position.z);}movingFurniture=null;furnitureStart=null;dragging=false;pinchStartDistance=0; };
    const wheel = (e: WheelEvent) => { if(view==='dollhouse'){distance=THREE.MathUtils.clamp(distance+e.deltaY*.012,Math.max(roomWidth,roomDepth)*.75,Math.max(roomWidth,roomDepth)*3.2);updateCamera();} };
    renderer.domElement.addEventListener('pointerdown',down); renderer.domElement.addEventListener('pointermove',move); renderer.domElement.addEventListener('pointerup',up); renderer.domElement.addEventListener('pointercancel',up); renderer.domElement.addEventListener('wheel',wheel);
    const keys = (e: KeyboardEvent) => {
      if (view !== 'walk') return;
      const step=.35; const forward = new THREE.Vector3(); camera.getWorldDirection(forward); forward.y=0; forward.normalize();
      const side = new THREE.Vector3().crossVectors(forward,camera.up).normalize();
      const key=e.key.toLowerCase();
      if(['arrowup','arrowdown','arrowleft','arrowright',' '].includes(key)) e.preventDefault();
      if(key==='w'||key==='arrowup') camera.position.addScaledVector(forward,step);
      if(key==='s'||key==='arrowdown') camera.position.addScaledVector(forward,-step);
      if(key==='a'||key==='arrowleft') camera.position.addScaledVector(side,-step);
      if(key==='d'||key==='arrowright') camera.position.addScaledVector(side,step);
      camera.position.x=THREE.MathUtils.clamp(camera.position.x,-roomWidth/2+.35,roomWidth/2-.35);
      camera.position.z=THREE.MathUtils.clamp(camera.position.z,-roomDepth/2+.35,roomDepth/2-.35);
    };
    window.addEventListener('keydown',keys);
    const resize = () => { if(!el) return; camera.aspect=el.clientWidth/Math.max(el.clientHeight,1); camera.updateProjectionMatrix(); renderer.setSize(el.clientWidth,el.clientHeight); };
    const observer = new ResizeObserver(resize); observer.observe(el);
    let raf=0; const animate=()=>{raf=requestAnimationFrame(animate);renderer.render(scene,camera);}; animate();
    api.current={camera,renderer,scene}; onReady?.();
    return () => { cancelAnimationFrame(raf); observer.disconnect(); window.removeEventListener('keydown',keys); renderer.domElement.removeEventListener('pointerdown',down); renderer.domElement.removeEventListener('pointermove',move); renderer.domElement.removeEventListener('pointerup',up); renderer.domElement.removeEventListener('pointercancel',up); renderer.domElement.removeEventListener('wheel',wheel); renderer.dispose(); scene.traverse(o=>{if(o instanceof THREE.Mesh){o.geometry.dispose(); const m=o.material; if(Array.isArray(m))m.forEach(x=>x.dispose());else m.dispose();}}); if(el.contains(renderer.domElement))el.removeChild(renderer.domElement); };
  }, [view, cameraPreset, styleMode, lightingMode, ceiling, planLines, roomWidth, roomDepth, doorSide, doorOffset, doorWidth, windowSide, windowOffset, windowWidth, planBounds, onReady, rooms, furnitureItems, focusRoom, styleMode, surfaceMode]);

  return <div className="scene-host" ref={host} />;
}

export default function App() {
  const [imageUrl,setImageUrl]=useState('');
  const [fileName,setFileName]=useState('');
  const [view,setView]=useState<ViewMode>('dollhouse');
  const [cameraPreset,setCameraPreset]=useState<CameraPreset>('perspective');
  const [styleMode,setStyleMode]=useState<StyleMode>('basic');
  const [surfaceMode,setSurfaceMode]=useState<SurfaceMode>('oak');
  const [lightingMode,setLightingMode]=useState<LightingMode>('day');
  const [ceiling,setCeiling]=useState(false);
  const [projectName,setProjectName]=useState('我的第一個 3D 空間');
  const [notice,setNotice]=useState('上傳家配圖後，即可開始建立空間。');
  const [analysis,setAnalysis]=useState<PlanAnalysis|null>(null);
  const lineDragRef=useRef<{index:number;mode:'move'|'start'|'end';pointerId:number}|null>(null);
  const openingDragRef=useRef<'door'|'window'|null>(null);
  const openingResizeRef=useRef<{kind:'door'|'window';edge:-1|1}|null>(null);
  const [analyzing,setAnalyzing]=useState(false);
  const [approvedLineIndexes,setApprovedLineIndexes]=useState<number[]>([]);
  const [manualTraceMode,setManualTraceMode]=useState(false);
  const [manualTraceStart,setManualTraceStart]=useState<{x:number;y:number}|null>(null);
  const [restoredLines,setRestoredLines]=useState<PlanLine[]>([]);
  const [sessionReady,setSessionReady]=useState(false);
  const [lastSaved,setLastSaved]=useState('');
  const [roomWidth,setRoomWidth]=useState(10);
  const [roomDepth,setRoomDepth]=useState(8);
  const [doorSide,setDoorSide]=useState('south');
  const [doorOffset,setDoorOffset]=useState(0.5);
  const [doorWidth,setDoorWidth]=useState(0.9);
  const [windowSide,setWindowSide]=useState('north');
  const [windowOffset,setWindowOffset]=useState(0.5);
  const [windowWidth,setWindowWidth]=useState(1.5);
  const [planBounds,setPlanBounds]=useState<PlanBounds>(DEFAULT_PLAN_BOUNDS);
  const [calibrationLineIndex,setCalibrationLineIndex]=useState('0');
  const [calibrationKnownLength,setCalibrationKnownLength]=useState(3);
  const [rooms,setRooms]=useState<RoomZone[]>([]);
  const [furnitureItems,setFurnitureItems]=useState<FurnitureItem[]>([]);
  const [layoutWarnings,setLayoutWarnings]=useState<string[]>([]);
  const [selectedFurnitureIds,setSelectedFurnitureIds]=useState<string[]>([]);
  const selectedFurniture=furnitureItems.filter(item=>selectedFurnitureIds.includes(item.id));
  const inspectFurnitureLayout=()=>{
    const warnings:string[]=[];
    const bounds=(item:FurnitureItem)=>{const points=furnitureCorners(item);return{left:Math.min(...points.map(p=>p.x)),right:Math.max(...points.map(p=>p.x)),back:Math.min(...points.map(p=>p.z)),front:Math.max(...points.map(p=>p.z))};};
    rooms.filter(room=>(room.type??inferRoomType(room.name))==='bathroom').forEach(room=>{
      const prefix=`智慧配置｜${room.name}｜`;
      const toilet=furnitureItems.find(item=>item.name===prefix+'馬桶');
      const vanity=furnitureItems.find(item=>item.name===prefix+'洗手台');
      const shower=furnitureItems.find(item=>item.name===prefix+'淋浴區');
      if(toilet&&vanity&&furnitureDistance(toilet,vanity)<.12)warnings.push(`${room.name}：馬桶與洗手台配置過近，請確認使用及清潔空間`);
      const checkFixtureFront=(item:FurnitureItem,label:string,clearance:number)=>{
        const angle=item.rotation*Math.PI/180,nx=Math.sin(angle),nz=Math.cos(angle);
        const access:FurnitureItem={...item,id:`${label}-access-check`,x:item.x+nx*(item.depth/2+clearance/2),z:item.z+nz*(item.depth/2+clearance/2),width:item.width*1.12,depth:clearance};
        const blocking=furnitureItems.find(other=>other.id!==item.id&&other.id!==toilet?.id&&other.id!==vanity?.id&&other.id!==shower?.id&&furnitureOverlap(access,other));
        if(blocking)warnings.push(`${room.name}：${label}前方使用空間受「${blocking.name}」阻擋，建議保留約 ${clearance.toFixed(2)}m`);
      };
      if(toilet)checkFixtureFront(toilet,'馬桶',.6);
      if(vanity)checkFixtureFront(vanity,'洗手台',.65);
      if(shower){
        const clearance=.65,angle=shower.rotation*Math.PI/180;
        const entry:FurnitureItem={...shower,id:'shower-entry-check',x:shower.x+Math.cos(angle)*(shower.width/2+clearance/2),z:shower.z-Math.sin(angle)*(shower.width/2+clearance/2),width:clearance,depth:shower.depth*.72};
        const blocking=furnitureItems.find(other=>other.id!==shower.id&&furnitureOverlap(entry,other));
        if(blocking)warnings.push(`${room.name}：淋浴入口側淨空受「${blocking.name}」阻擋，建議保留約 0.65m 進出空間`);
      }
      if(toilet&&shower&&furnitureDistance(toilet,shower)<.12)warnings.push(`${room.name}：馬桶與淋浴區配置過近，建議保留乾濕分離及出入空間`);
      if(vanity&&shower&&furnitureDistance(vanity,shower)<.12)warnings.push(`${room.name}：洗手台與淋浴區配置過近，請確認淋浴門及站立空間`);
      if(room.width<1.35||room.depth<1.35)warnings.push(`${room.name}：空間較狹小，馬桶、洗手台與淋浴區可能需要縮減尺寸或改用淋浴拉門`);
    });
    furnitureItems.forEach((item,index)=>{
      const corners=furnitureCorners(item);
      const fitsRoom=rooms.length?rooms.some(room=>corners.every(p=>p.x>=room.x-room.width/2-.02&&p.x<=room.x+room.width/2+.02&&p.z>=room.z-room.depth/2-.02&&p.z<=room.z+room.depth/2+.02)):corners.every(p=>p.x>=-roomWidth/2-.02&&p.x<=roomWidth/2+.02&&p.z>=-roomDepth/2-.02&&p.z<=roomDepth/2+.02);
      if(!fitsRoom)warnings.push(`${item.name}：超出房間範圍或未完整落在任何已設定房間內`);
      if(item.kind==='bed'){
        const angle=item.rotation*Math.PI/180;
        const sideX=Math.cos(angle),sideZ=-Math.sin(angle);
        const sideClearance=.55,footClearance=.6;
        for(const sign of [-1,1]){
          const access:FurnitureItem={...item,id:'bed-side-access-check',x:item.x+sideX*sign*(item.width/2+sideClearance/2),z:item.z+sideZ*sign*(item.width/2+sideClearance/2),width:sideClearance,depth:item.depth*.82,rotation:item.rotation};
          const blocking=furnitureItems.find(other=>other.id!==item.id&&!other.name.endsWith('｜床頭櫃')&&furnitureOverlap(access,other));
          if(blocking)warnings.push(`${item.name}：${sign<0?'左':'右'}側下床動線受「${blocking.name}」阻擋，建議保留約 0.55m`);
        }
        const foot:FurnitureItem={...item,id:'bed-foot-access-check',x:item.x+Math.sin(angle)*(item.depth/2+footClearance/2),z:item.z+Math.cos(angle)*(item.depth/2+footClearance/2),width:item.width*.86,depth:footClearance,rotation:item.rotation};
        const footBlocker=furnitureItems.find(other=>other.id!==item.id&&furnitureOverlap(foot,other));
        if(footBlocker)warnings.push(`${item.name}：床尾通道受「${footBlocker.name}」阻擋，建議保留約 0.6m`);
      }
      if(item.kind==='wardrobe'){
        const angle=item.rotation*Math.PI/180,nx=Math.sin(angle),nz=Math.cos(angle),clearance=.65;
        const access:FurnitureItem={...item,id:'wardrobe-access-check',x:item.x+nx*(item.depth/2+clearance/2),z:item.z+nz*(item.depth/2+clearance/2),width:item.width*.94,depth:clearance};
        const blocking=furnitureItems.find(other=>other.id!==item.id&&furnitureOverlap(access,other));
        if(blocking)warnings.push(`${item.name}：前方開櫃空間受「${blocking.name}」阻擋，建議保留至少 0.65m`);
      }
      if(item.kind==='box'&&item.name.includes('茶几')){
        const roomName=item.name.split('｜')[1]??'';
        const prefix='智慧配置｜'+roomName+'｜';
        const sofa=furnitureItems.find(other=>other.kind==='sofa'&&other.name.startsWith(prefix));
        const tv=furnitureItems.find(other=>other.kind==='tv-cabinet'&&other.name.startsWith(prefix));
        if(sofa&&furnitureClearanceOverlap(item,sofa,.35))warnings.push(`${item.name}：與沙發間距不足 0.35m，可能影響坐下及起身動線`);
        if(tv&&furnitureClearanceOverlap(item,tv,.4))warnings.push(`${item.name}：與電視櫃間距不足 0.4m，建議保留取物及清潔空間`);
        if(sofa&&tv){
          const angle=item.rotation*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle);
          for(const sign of [-1,1]){
            const sidePath:FurnitureItem={...item,id:'coffee-side-path',x:item.x+sign*(item.width/2+.3)*cos,z:item.z-sign*(item.width/2+.3)*sin,width:.55,depth:item.depth*.9,rotation:item.rotation};
            const blocker=furnitureItems.find(other=>other.id!==item.id&&other.id!==sofa.id&&other.id!==tv.id&&furnitureOverlap(sidePath,other));
            if(blocker)warnings.push(`${item.name}：${sign<0?'左':'右'}側繞行空間受「${blocker.name}」阻擋，建議保留約 0.55m`);
          }
        }
      }
      if(item.kind==='kitchen-counter'){
        const angle=item.rotation*Math.PI/180,nx=Math.sin(angle),nz=Math.cos(angle),clearance=.9;
        const access:FurnitureItem={...item,id:'counter-access-check',x:item.x+nx*(item.depth/2+clearance/2),z:item.z+nz*(item.depth/2+clearance/2),width:item.width*.94,depth:clearance};
        const blocking=furnitureItems.find(other=>other.id!==item.id&&furnitureOverlap(access,other));
        if(blocking)warnings.push(`${item.name}：檯面前方備料及操作空間受「${blocking.name}」阻擋，建議保留約 0.9m`);
      }
      if(item.kind==='fridge'){
        const access:FurnitureItem={...item,id:'fridge-access-check',x:item.x+Math.sin(item.rotation*Math.PI/180)*(item.depth/2+.42),z:item.z+Math.cos(item.rotation*Math.PI/180)*(item.depth/2+.42),width:item.width*.9,depth:.84,rotation:item.rotation};
        const blocking=furnitureItems.find(other=>other.id!==item.id&&other.kind!=='kitchen-counter'&&furnitureOverlap(access,other));
        if(blocking)warnings.push(`${item.name}：冰箱前方開門及取物空間受「${blocking.name}」阻擋，建議保留約 0.84m`);
        const counters=furnitureItems.filter(other=>other.kind==='kitchen-counter');
        const roomName=item.name.split('｜')[1];
        const roomPrefix=roomName?`智慧配置｜${roomName}｜`:'';
        const counter=(roomPrefix?counters.find(other=>other.name.startsWith(roomPrefix)):undefined)??counters.sort((a,b)=>furnitureDistance(item,a)-furnitureDistance(item,b))[0];
        if(counter){
          const gap=furnitureDistance(item,counter);
          if(gap>1.8)warnings.push(`${item.name} 與廚具檯面距離偏遠（約 ${gap.toFixed(2)}m），備料及取物動線可能不順`);
          const angle=counter.rotation*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle);
          const appliancePoint=(localX:number)=>({x:counter.x+localX*cos,z:counter.z-localX*sin});
          const sink=appliancePoint(-counter.width*.2),hob=appliancePoint(counter.width*.25);
          const sinkDistance=Math.hypot(item.x-sink.x,item.z-sink.z);
          const hobDistance=Math.hypot(item.x-hob.x,item.z-hob.z);
          if(sinkDistance>2.7)warnings.push(`${item.name} 至水槽工作點約 ${sinkDistance.toFixed(2)}m，取水與備料動線偏長`);
          if(hobDistance>2.7)warnings.push(`${item.name} 至爐台工作點約 ${hobDistance.toFixed(2)}m，取食材與烹調動線偏長`);
          if(sinkDistance<.6||hobDistance<.6)warnings.push(`${item.name} 與檯面工作點過近，請確認冰箱門片及站立操作空間`);
        }
      }
      if(item.kind==='sofa'){
        const tv=furnitureItems.find(other=>other.kind==='tv-cabinet'&&other.name.includes(item.name.split('｜')[1]??''));
        if(tv){
          const angle=item.rotation*Math.PI/180,nx=Math.sin(angle),nz=Math.cos(angle),dx=tv.x-item.x,dz=tv.z-item.z;
          const sofaHalf=item.depth/2;
          const tvAngle=tv.rotation*Math.PI/180,diff=angle-tvAngle;
          const tvHalf=Math.abs(Math.sin(diff))*tv.width/2+Math.abs(Math.cos(diff))*tv.depth/2;
          const distance=Math.abs(dx*nx+dz*nz)-sofaHalf-tvHalf;
          const lateral=Math.abs(dx*(-nz)+dz*nx);
          const lateralLimit=item.width/2+Math.abs(Math.cos(diff))*tv.width/2+Math.abs(Math.sin(diff))*tv.depth/2;
          if(distance<1.2)warnings.push(`${item.name} 與電視櫃：估算觀看距離約 ${Math.max(0,distance).toFixed(2)}m，可能太近`);
          else if(distance>3.5)warnings.push(`${item.name} 與電視櫃：估算觀看距離約 ${distance.toFixed(2)}m，可能太遠`);
          if(lateral>lateralLimit)warnings.push(`${item.name} 與電視櫃：兩者中心偏移較大，建議調整觀看方向`);
          const facing=(dx*nx+dz*nz)/(Math.hypot(dx,dz)||1);
          if(facing<.25)warnings.push(`${item.name} 與電視櫃：電視櫃位於沙發側後方或側面，建議調整沙發朝向`);
        }
      }
      if(item.kind==='chair'&&item.name.includes('餐椅')){
        const table=furnitureItems.find(other=>other.kind==='dining-table'&&other.name.includes(item.name.split('｜')[1]??''));
        if(table){
          const dx=item.x-table.x,dz=item.z-table.z,length=Math.hypot(dx,dz)||1,nx=dx/length,nz=dz/length,clearance=.55;
          const chairRadius=Math.abs(nx)*item.width/2+Math.abs(nz)*item.depth/2;
          const access:FurnitureItem={...item,id:'dining-chair-access-check',x:item.x+nx*(chairRadius+clearance/2),z:item.z+nz*(chairRadius+clearance/2),width:item.width*.92,depth:clearance,rotation:Math.atan2(nx,nz)*180/Math.PI};
          const blocking=furnitureItems.find(other=>other.id!==item.id&&other.id!==table.id&&furnitureOverlap(access,other));
          if(blocking)warnings.push(`${item.name}：拉椅空間受「${blocking.name}」阻擋，建議餐椅後方保留約 0.55m`);
        }
      }
      for(let j=0;j<index;j++){
        const other=furnitureItems[j];
        if(furnitureOverlap(item,other)){warnings.push(`${item.name} 與 ${other.name}：家具範圍重疊`);continue;}
        const a=bounds(item),b=bounds(other),xOverlap=Math.min(a.right,b.right)-Math.max(a.left,b.left),zOverlap=Math.min(a.front,b.front)-Math.max(a.back,b.back);
        const gap=xOverlap>.12?Math.max(a.back-b.front,b.back-a.front):zOverlap>.12?Math.max(a.left-b.right,b.left-a.right):Infinity;
        if(gap>.04&&gap<.75)warnings.push(`${item.name} 與 ${other.name}：估算通行淨寬僅 ${gap.toFixed(2)}m（建議至少 0.75m）`);
      }
    });
    rooms.filter(room=>(room.type??inferRoomType(room.name))==='living').forEach(room=>{
      const prefix='智慧配置｜'+room.name+'｜';
      const sofa=furnitureItems.find(item=>item.kind==='sofa'&&item.name.startsWith(prefix));
      const tv=furnitureItems.find(item=>item.kind==='tv-cabinet'&&item.name.startsWith(prefix));
      const coffee=furnitureItems.find(item=>item.name===prefix+'茶几');
      if(sofa&&tv&&coffee){
        const dx=tv.x-sofa.x,dz=tv.z-sofa.z,length=Math.hypot(dx,dz)||1;
        const ux=dx/length,uz=dz/length;
        const along=(coffee.x-sofa.x)*ux+(coffee.z-sofa.z)*uz;
        const lateral=Math.abs((coffee.x-(sofa.x+tv.x)/2)*(-uz)+(coffee.z-(sofa.z+tv.z)/2)*ux);
        if(along<.25||along>length-.25)warnings.push(`${room.name}：茶几未落在沙發與電視櫃之間，建議調整位置`);
        if(lateral>.55)warnings.push(`${room.name}：茶几偏離沙發與電視櫃的觀看中心線約 ${lateral.toFixed(2)}m`);
      }
      if(sofa&&tv){
        const dx=tv.x-sofa.x,dz=tv.z-sofa.z,length=Math.hypot(dx,dz)||1;
        const ux=dx/length,uz=dz/length;
        const sofaProjection=Math.abs(ux*Math.sin(sofa.rotation*Math.PI/180)+uz*Math.cos(sofa.rotation*Math.PI/180));
        const tvProjection=Math.abs(ux*Math.sin(tv.rotation*Math.PI/180)+uz*Math.cos(tv.rotation*Math.PI/180));
        if(sofaProjection<.45||tvProjection<.45)warnings.push(`${room.name}：沙發或電視櫃朝向與彼此位置不一致，建議確認觀看方向`);
      }
    });
    rooms.filter(room=>(room.type??inferRoomType(room.name))==='bedroom').forEach(room=>{
      const prefix='智慧配置｜'+room.name+'｜';
      const bed=furnitureItems.find(item=>item.name===prefix+'雙人床'||item.name===prefix+'標準雙人床（小坪數）');
      const wardrobe=furnitureItems.find(item=>item.name===prefix+'衣櫃');
      if(bed&&wardrobe){
        const gap=furnitureDistance(bed,wardrobe);
        if(gap<.55)warnings.push(`${room.name}：床與衣櫃間距僅 ${gap.toFixed(2)}m，建議保留至少 0.55m`);
        else if(gap>2.2)warnings.push(`${room.name}：衣櫃距離床組較遠（${gap.toFixed(2)}m），可考慮重新安排臥室動線`);
        const angle=wardrobe.rotation*Math.PI/180;
        const facing=(Math.sin(angle)*(bed.x-wardrobe.x)+Math.cos(angle)*(bed.z-wardrobe.z))/(Math.hypot(bed.x-wardrobe.x,bed.z-wardrobe.z)||1);
        if(facing<.15)warnings.push(`${room.name}：衣櫃正面未朝向床組，請確認開櫃方向與使用動線`);
      }
    });
    rooms.forEach(room=>{
      const side=room.doorSide??'north',offset=room.doorOffset??.5;
      const horizontal=side==='north'||side==='south';
      const center=(horizontal?room.x-room.width/2:room.z-room.depth/2)+offset*(horizontal?room.width:room.depth);
      const edge=horizontal?(side==='north'?room.z-room.depth/2:room.z+room.depth/2):(side==='west'?room.x-room.width/2:room.x+room.width/2);
      const openingHalf=.45,clearanceDepth=.75;
      furnitureItems.forEach(item=>{
        const points=furnitureCorners(item);
        const along=horizontal?points.map(p=>p.x):points.map(p=>p.z);
        const inward=horizontal?points.map(p=>side==='north'?p.z-edge:edge-p.z):points.map(p=>side==='west'?p.x-edge:edge-p.x);
        const overlapsDoorWidth=Math.min(...along)<center+openingHalf&&Math.max(...along)>center-openingHalf;
        const intrudesDoorway=Math.min(...inward)<clearanceDepth&&Math.max(...inward)>-.03;
        if(overlapsDoorWidth&&intrudesDoorway)warnings.push(room.name+'｜'+item.name+'：占用房門前約 0.75m 通行區，請移開家具');
      });
    });
    rooms.forEach(room=>{
      const touches=(side:'north'|'south'|'east'|'west')=>side==='north'?room.z-room.depth/2<=-roomDepth/2+.28:side==='south'?room.z+room.depth/2>=roomDepth/2-.28:side==='west'?room.x-room.width/2<=-roomWidth/2+.28:room.x+room.width/2>=roomWidth/2-.28;
      const side=room.windowSide&&room.windowSide!=='none'?room.windowSide:(['north','south','east','west'] as const).find(candidate=>candidate===windowSide&&touches(candidate));
      if(!side)return;
      const horizontal=side==='north'||side==='south',span=horizontal?room.width:room.depth;
      const offset=room.windowSide?room.windowOffset??.5:windowOffset;
      const width=room.windowSide?room.windowWidth??1.5:windowWidth;
      const center=(horizontal?room.x-room.width/2:room.z-room.depth/2)+offset*span;
      const half=Math.min(width,span*.7)/2;
      const direction=side==='north'?'北':side==='south'?'南':side==='east'?'東':'西';
      furnitureItems.filter(item=>item.kind!=='curtain').forEach(item=>{
        const points=furnitureCorners(item);
        const belongs=points.every(p=>p.x>=room.x-room.width/2-.02&&p.x<=room.x+room.width/2+.02&&p.z>=room.z-room.depth/2-.02&&p.z<=room.z+room.depth/2+.02);
        if(!belongs)return;
        const along=horizontal?points.map(p=>p.x):points.map(p=>p.z);
        const across=side==='north'?points.map(p=>p.z-(room.z-room.depth/2)):side==='south'?points.map(p=>(room.z+room.depth/2)-p.z):side==='west'?points.map(p=>p.x-(room.x-room.width/2)):points.map(p=>(room.x+room.width/2)-p.x);
        const overlaps=Math.min(...along)<=center+half&&Math.max(...along)>=center-half;
        if(overlaps&&Math.min(...across)<.65)warnings.push(`${room.name}｜${item.name}：可能遮擋${direction}側窗戶，請保留採光與窗簾空間`);
      });
    });
    setLayoutWarnings(warnings.length?warnings.slice(0,30):['檢查完成：目前沒有偵測到家具重疊、越界、門口阻擋或狹窄通道。','通道淨寬以家具外框估算，仍請在 3D 畫面確認實際動線。']);
  };
  const smartArrangeFurniture=()=>{
    if(!rooms.length){setLayoutWarnings(['請先建立房間分區，系統才能依房間類型安排家具。']);return;}
    const manual=furnitureItems.filter(item=>!item.name.startsWith('智慧配置｜'));
    const placed:FurnitureItem[]=[...manual];
    const templates=(room:RoomZone):{kind:FurnitureKind;name:string;width:number;depth:number;height:number;color:string;positions:[number,number][]}[]=>{
      const w=Math.max(.5,room.width),d=Math.max(.5,room.depth),type=room.type??inferRoomType(room.name);
      if(type==='bedroom'){
        const compact=w*d<8.5||w<2.8||d<2.8;
        const bedWidth=Math.min(compact?1.35:1.65,w*.58);
        const bedDepth=Math.min(compact?1.9:2,d*.56);
        const wardrobeWidth=Math.min(compact?1.05:1.4,w*.52);
        return [{kind:'bed',name:compact?'標準雙人床（小坪數）':'雙人床',width:bedWidth,depth:bedDepth,height:.42,color:'#d7c2aa',positions:[[0,-.12],[0,.12],[-.12,0],[.12,0]]},{kind:'wardrobe',name:'衣櫃',width:wardrobeWidth,depth:.55,height:2.05,color:'#c5ad91',positions:[[0,-.38],[0,.38],[-.35,0],[.35,0]]}];
      }
      if(type==='living')return [{kind:'sofa',name:'三人沙發',width:Math.min(2.1,w*.7),depth:Math.min(.85,d*.28),height:.78,color:'#9b8068',positions:[[0,-.3],[0,.3],[-.25,0],[.25,0]]},{kind:'tv-cabinet',name:'電視櫃',width:Math.min(1.6,w*.65),depth:.42,height:.52,color:'#a58b70',positions:[[0,.34],[0,-.34],[-.3,0],[.3,0]]},{kind:'box',name:'茶几',width:Math.min(1.05,w*.36),depth:Math.min(.58,d*.2),height:.42,color:'#b99b7c',positions:[[0,0],[0,.12],[0,-.12]]}];
      if(type==='dining')return [{kind:'dining-table',name:'餐桌',width:Math.min(1.5,w*.62),depth:Math.min(.85,d*.52),height:.76,color:'#a98562',positions:[[0,0],[0,-.18],[0,.18]]}];
      if(type==='kitchen')return [{kind:'kitchen-counter',name:'廚具檯面（含水槽及爐台）',width:Math.min(1.8,w*.72),depth:Math.min(.62,d*.3),height:.9,color:'#b8a18a',positions:[[0,-.32],[0,.32],[-.3,0],[.3,0]]},{kind:'fridge',name:'雙門冰箱',width:Math.min(.72,w*.28),depth:Math.min(.72,d*.3),height:1.85,color:'#cbd2d5',positions:[[.32,.25],[-.32,.25],[.32,-.25],[-.32,-.25]]}];
      if(type==='bathroom'){
        const minSide=Math.min(w,d),area=w*d;
        const compact=area<4.2||minSide<1.85;
        // Scale fixtures progressively for compact bathrooms; retain usable proportions rather than forcing full-size objects into tiny rooms.
        const toiletWidth=Math.min(compact?.38:.42,w*.27);
        const toiletDepth=Math.min(compact?.62:.68,d*.34);
        const vanityWidth=Math.min(compact?.5:.62,w*.36);
        const vanityDepth=Math.min(compact?.38:.48,d*.27);
        const showerSide=Math.min(compact?.66:.9,w*.44,d*.44);
        const doorSide=room.doorSide??'north';
        const awayFromDoor:[number,number]=doorSide==='north'?[.28,.28]:doorSide==='south'?[-.28,-.28]:doorSide==='west'?[.28,-.28]:[-.28,.28];
        const corners:[number,number][]=[awayFromDoor,[awayFromDoor[0],-awayFromDoor[1]],[-awayFromDoor[0],awayFromDoor[1]],[-awayFromDoor[0],-awayFromDoor[1]]];
        const nearDoorSide:[number,number]=doorSide==='north'?[.28,-.28]:doorSide==='south'?[-.28,.28]:doorSide==='west'?[-.28,-.28]:[.28,.28];
        // Place the shower in the far corner first, then the toilet, then the vanity near the entrance where possible.
        return [
          {kind:'box',name:'淋浴區',width:showerSide,depth:showerSide,height:.04,color:'#b9d4df',positions:corners},
          {kind:'box',name:'馬桶',width:toiletWidth,depth:toiletDepth,height:.42,color:'#eef1f2',positions:[corners[1],corners[2],corners[3],corners[0]]},
          {kind:'box',name:'洗手台',width:vanityWidth,depth:vanityDepth,height:.86,color:'#d9e1e4',positions:[nearDoorSide,corners[1],corners[2],corners[3]]}
        ];
      }
      if(type==='study')return [{kind:'desk',name:'書桌',width:Math.min(1.2,w*.62),depth:Math.min(.62,d*.34),height:.76,color:'#a98562',positions:[[0,-.3],[0,.3],[-.25,0],[.25,0]]}];
      return [{kind:'box',name:'收納家具',width:Math.min(1.2,w*.45),depth:Math.min(.7,d*.35),height:.75,color:'#b8a18a',positions:[[0,0],[-.25,-.2],[.25,.2]]}];
    };
    const inside=(item:FurnitureItem,room:RoomZone)=>furnitureCorners(item).every(p=>p.x>=room.x-room.width/2+.04&&p.x<=room.x+room.width/2-.04&&p.z>=room.z-room.depth/2+.04&&p.z<=room.z+room.depth/2-.04);
    const nearDoor=(item:FurnitureItem,room:RoomZone)=>{const side=room.doorSide??'north',offset=room.doorOffset??.5,halfDoor=.46,clearance=.82,points=furnitureCorners(item),xs=points.map(p=>p.x),zs=points.map(p=>p.z),minX=Math.min(...xs),maxX=Math.max(...xs),minZ=Math.min(...zs),maxZ=Math.max(...zs);if(side==='north'||side==='south'){const center=room.x-room.width/2+room.width*offset,along=minX<=center+halfDoor&&maxX>=center-halfDoor;const depth=side==='north'?minZ-room.z+room.depth/2:room.z+room.depth/2-maxZ;return along&&depth>=-.04&&depth<clearance;}const center=room.z-room.depth/2+room.depth*offset,along=minZ<=center+halfDoor&&maxZ>=center-halfDoor;const depth=side==='west'?minX-room.x+room.width/2:room.x+room.width/2-maxX;return along&&depth>=-.04&&depth<clearance;};
    const nearWindow=(item:FurnitureItem,room:RoomZone)=>{
      if(item.kind==='curtain')return false;
      const side=room.windowSide??(windowSide==='north'&&room.z-room.depth/2<=-roomDepth/2+.28?'north':windowSide==='south'&&room.z+room.depth/2>=roomDepth/2-.28?'south':windowSide==='west'&&room.x-room.width/2<=-roomWidth/2+.28?'west':windowSide==='east'&&room.x+room.width/2>=roomWidth/2-.28?'east':'none');
      if(side==='none')return false;
      const horizontal=side==='north'||side==='south',span=horizontal?room.width:room.depth;
      const offset=room.windowOffset??.5,width=room.windowWidth??Math.min(windowWidth,span*.7);
      const center=(horizontal?room.x-room.width/2:room.z-room.depth/2)+offset*span,half=Math.min(width,span*.7)/2+.12;
      const points=furnitureCorners(item),along=horizontal?points.map(p=>p.x):points.map(p=>p.z);
      const across=side==='north'?points.map(p=>p.z-(room.z-room.depth/2)):side==='south'?points.map(p=>(room.z+room.depth/2)-p.z):side==='west'?points.map(p=>p.x-(room.x-room.width/2)):points.map(p=>(room.x+room.width/2)-p.x);
      return Math.min(...along)<=center+half&&Math.max(...along)>=center-half&&Math.min(...across)<.68;
    };
    const wardrobeAccessClear=(item:FurnitureItem,others:FurnitureItem[])=>{
      if(item.kind!=='wardrobe')return true;
      const angle=item.rotation*Math.PI/180,nx=Math.sin(angle),nz=Math.cos(angle),clearance=.65;
      const access:FurnitureItem={...item,id:'wardrobe-access-check',x:item.x+nx*(item.depth/2+clearance/2),z:item.z+nz*(item.depth/2+clearance/2),width:item.width*.94,depth:clearance};
      return !others.some(other=>other.id!==item.id&&furnitureOverlap(access,other));
    };
    const kitchenCounterAccessClear=(counter:FurnitureItem,others:FurnitureItem[])=>{
      if(counter.kind!=='kitchen-counter')return true;
      const angle=counter.rotation*Math.PI/180,nx=Math.sin(angle),nz=Math.cos(angle),clearance=.9;
      const access:FurnitureItem={...counter,id:'kitchen-counter-access-check',x:counter.x+nx*(counter.depth/2+clearance/2),z:counter.z+nz*(counter.depth/2+clearance/2),width:counter.width*.94,depth:clearance};
      return !others.some(other=>other.id!==counter.id&&furnitureOverlap(access,other));
    };
    const showerEntryClear=(shower:FurnitureItem,others:FurnitureItem[])=>{
      const clearance=.65,angle=shower.rotation*Math.PI/180;
      // The fixed glass leaves an opening on the shower's local +X side.
      const access:FurnitureItem={...shower,id:'shower-entry-check',x:shower.x+Math.cos(angle)*(shower.width/2+clearance/2),z:shower.z-Math.sin(angle)*(shower.width/2+clearance/2),width:clearance,depth:shower.depth*.72};
      return !others.some(other=>other.id!==shower.id&&furnitureOverlap(access,other));
    };
    const bathroomFixtureAccessClear=(item:FurnitureItem,others:FurnitureItem[])=>{
      const isToilet=item.name.endsWith('｜馬桶'),isVanity=item.name.endsWith('｜洗手台');
      if(!isToilet&&!isVanity)return true;
      const clearance=isToilet?.6:.65,angle=item.rotation*Math.PI/180,nx=Math.sin(angle),nz=Math.cos(angle);
      const access:FurnitureItem={...item,id:'bathroom-fixture-access-check',x:item.x+nx*(item.depth/2+clearance/2),z:item.z+nz*(item.depth/2+clearance/2),width:item.width*1.12,depth:clearance};
      return !others.some(other=>furnitureOverlap(access,other));
    };
    const canPlace=(item:FurnitureItem,room:RoomZone)=>inside(item,room)&&!nearDoor(item,room)&&!nearWindow(item,room)&&!placed.some(other=>furnitureOverlap(item,other))&&wardrobeAccessClear(item,placed);
    const placementIssues:string[]=[];
    for(const room of rooms){
      for(const template of templates(room)){
        let accepted:FurnitureItem|null=null;
        const candidates:{x:number;z:number;rotation:number}[]=[];
        if(template.name==='茶几'){
          const sofa=placed.find(item=>item.name==='智慧配置｜'+room.name+'｜三人沙發');
          const tv=placed.find(item=>item.name==='智慧配置｜'+room.name+'｜電視櫃');
          if(sofa&&tv){
            const dx=tv.x-sofa.x,dz=tv.z-sofa.z,length=Math.hypot(dx,dz)||1,ux=dx/length,uz=dz/length;
            const sofaHalf=sofa.rotation===90?sofa.width/2:sofa.depth/2;
            const coffeeHalf=sofa.rotation===90?template.width/2:template.depth/2;
            const distance=sofaHalf+coffeeHalf+.38;
            candidates.push({x:sofa.x+ux*distance,z:sofa.z+uz*distance,rotation:sofa.rotation});
          }
        }
        if(template.kind==='wardrobe'){
          const bed=placed.find(item=>item.kind==='bed'&&item.name.startsWith('智慧配置｜'+room.name+'｜'));
          if(bed){
            const rotated=bed.rotation===90;
            const gap=bed.depth/2+template.depth/2+.72;
            if(rotated){
              candidates.push({x:bed.x+gap,z:bed.z,rotation:90},{x:bed.x-gap,z:bed.z,rotation:90});
            }else{
              candidates.push({x:bed.x,z:bed.z+gap,rotation:0},{x:bed.x,z:bed.z-gap,rotation:0});
            }
          }
        }
        if(template.kind==='tv-cabinet'){
          const sofa=placed.find(item=>item.name==='智慧配置｜'+room.name+'｜三人沙發');
          if(sofa){
            const rotation=sofa.rotation===90?90:0;
            const gap=rotation===0?sofa.depth/2+template.depth/2+1.55:sofa.width/2+template.width/2+1.55;
            if(rotation===0){candidates.push({x:sofa.x,z:sofa.z+gap,rotation},{x:sofa.x,z:sofa.z-gap,rotation});}
            else{candidates.push({x:sofa.x+gap,z:sofa.z,rotation},{x:sofa.x-gap,z:sofa.z,rotation});}
          }
        }
        for(const [ox,oz] of template.positions)candidates.push({x:room.x+ox*room.width,z:room.z+oz*room.depth,rotation:room.width<room.depth?90:0});
        const wallInset=.12;
        const wallOffsets=[0,-.18,.18,-.32,.32];
        for(const rotation of [0,90]){
          const alongX=rotation===0;
          const halfAlong=alongX?template.width/2:template.depth/2;
          const halfAcross=alongX?template.depth/2:template.width/2;
          for(const offset of wallOffsets){
            const along=offset*(alongX?room.width:room.depth);
            candidates.push({x:room.x+along,z:room.z-room.depth/2+halfAcross+wallInset,rotation});
            candidates.push({x:room.x+along,z:room.z+room.depth/2-halfAcross-wallInset,rotation});
            candidates.push({x:room.x-room.width/2+halfAcross+wallInset,z:room.z+along,rotation});
            candidates.push({x:room.x+room.width/2-halfAcross-wallInset,z:room.z+along,rotation});
          }
        }
        let failedBounds=false,failedDoor=false,failedWindow=false,failedOverlap=false,failedAccess=false,failedApplianceAccess=false;
        let acceptedScore=Number.POSITIVE_INFINITY;
        const doorSide=room.doorSide??'north',doorOffset=room.doorOffset??.5;
        const doorCenter=doorSide==='north'||doorSide==='south'
          ?{x:room.x-room.width/2+room.width*doorOffset,z:room.z+(doorSide==='north'?-room.depth/2:room.depth/2)}
          :{x:room.x+(doorSide==='west'?-room.width/2:room.width/2),z:room.z-room.depth/2+room.depth*doorOffset};
        for(const [candidateIndex,spot] of candidates.entries()){
          const candidate:FurnitureItem={...template,id:crypto.randomUUID(),name:'智慧配置｜'+room.name+'｜'+template.name,x:spot.x,z:spot.z,rotation:spot.rotation};
          if(!inside(candidate,room)){failedBounds=true;continue;}
          if(nearDoor(candidate,room)){failedDoor=true;continue;}
          if(nearWindow(candidate,room)){failedWindow=true;continue;}
          if(placed.some(other=>furnitureOverlap(candidate,other))){failedOverlap=true;continue;}
          if(template.kind==='wardrobe'&&!wardrobeAccessClear(candidate,placed)){failedAccess=true;continue;}
          if(template.kind==='kitchen-counter'&&!kitchenCounterAccessClear(candidate,placed)){failedApplianceAccess=true;continue;}
          if(template.name==='淋浴區'&&!showerEntryClear(candidate,placed)){failedAccess=true;continue;}
          if((template.name==='馬桶'||template.name==='洗手台')&&!bathroomFixtureAccessClear(candidate,placed)){failedAccess=true;continue;}
          if(template.kind==='fridge'){
            const access:FurnitureItem={...candidate,id:'fridge-access-check',x:candidate.x+Math.sin(candidate.rotation*Math.PI/180)*(candidate.depth/2+.42),z:candidate.z+Math.cos(candidate.rotation*Math.PI/180)*(candidate.depth/2+.42),width:candidate.width*.9,depth:.84,rotation:candidate.rotation};
            if(placed.some(other=>other.kind!=='kitchen-counter'&&furnitureOverlap(access,other))){failedApplianceAccess=true;continue;}
            const counter=placed.find(other=>other.kind==='kitchen-counter');
            if(counter&&!kitchenCounterAccessClear(counter,[...placed,candidate])){failedApplianceAccess=true;continue;}
          }
          if(template.name==='茶几'){
            const prefix='智慧配置｜'+room.name+'｜';
            const sofa=placed.find(other=>other.kind==='sofa'&&other.name.startsWith(prefix));
            const tv=placed.find(other=>other.kind==='tv-cabinet'&&other.name.startsWith(prefix));
            if((sofa&&furnitureClearanceOverlap(candidate,sofa,.35))||(tv&&furnitureClearanceOverlap(candidate,tv,.4))){failedOverlap=true;continue;}
          }
          // Evaluate every valid candidate: prefer a position away from the doorway while keeping a gentle bias toward the room center.
          const centerDistance=Math.hypot(candidate.x-room.x,candidate.z-room.z);
          const doorDistance=Math.hypot(candidate.x-doorCenter.x,candidate.z-doorCenter.z);
          const roomIsWide=room.width>=room.depth;
          const itemIsWide=candidate.width>=candidate.depth;
          const preferredRotation=roomIsWide?0:90;
          const orientationMismatch=itemIsWide
            ?(candidate.rotation===preferredRotation?0:.22)
            :(candidate.rotation===preferredRotation?0:.08);
          const roomAspect=Math.max(room.width,room.depth)/Math.max(.5,Math.min(room.width,room.depth));
          const narrowRoomPenalty=roomAspect>2.1&&candidate.rotation!==preferredRotation ? .12 : 0;
          let livingRelationshipPenalty=0;
          if(template.name==='茶几'){
            const prefix='智慧配置｜'+room.name+'｜';
            const sofa=placed.find(other=>other.kind==='sofa'&&other.name.startsWith(prefix));
            const tv=placed.find(other=>other.kind==='tv-cabinet'&&other.name.startsWith(prefix));
            if(sofa&&tv){
              const dx=tv.x-sofa.x,dz=tv.z-sofa.z,length=Math.hypot(dx,dz)||1;
              const ux=dx/length,uz=dz/length;
              const mx=(sofa.x+tv.x)/2,mz=(sofa.z+tv.z)/2;
              const along=(candidate.x-sofa.x)*ux+(candidate.z-sofa.z)*uz;
              const lateral=Math.abs((candidate.x-mx)*(-uz)+(candidate.z-mz)*ux);
              livingRelationshipPenalty+=Math.hypot(candidate.x-mx,candidate.z-mz)*.32;
              livingRelationshipPenalty+=lateral*.45;
              if(along<.25||along>length-.25)livingRelationshipPenalty+=.8;
            }
          }
          let bedroomRelationshipPenalty=0;
          if(template.kind==='wardrobe'){
            const bed=placed.find(other=>other.kind==='bed'&&other.name.startsWith('智慧配置｜'+room.name+'｜'));
            if(bed){
              const edgeGap=furnitureDistance(candidate,bed);
              const targetGap=.72;
              bedroomRelationshipPenalty+=Math.abs(edgeGap-targetGap)*.42;
              const frontX=Math.sin(candidate.rotation*Math.PI/180),frontZ=Math.cos(candidate.rotation*Math.PI/180);
              const towardBedX=bed.x-candidate.x,towardBedZ=bed.z-candidate.z;
              const towardLength=Math.hypot(towardBedX,towardBedZ)||1;
              const facingScore=(frontX*towardBedX+frontZ*towardBedZ)/towardLength;
              bedroomRelationshipPenalty+=(1-facingScore)*.22;
              const lateralOffset=Math.abs((candidate.x-bed.x)*Math.cos(bed.rotation*Math.PI/180)+(candidate.z-bed.z)*Math.sin(bed.rotation*Math.PI/180));
              bedroomRelationshipPenalty+=Math.max(0,lateralOffset-.35)*.18;
            }
          }
          const score=centerDistance*.12-doorDistance*.28+orientationMismatch+narrowRoomPenalty+bedroomRelationshipPenalty+livingRelationshipPenalty+candidateIndex*.001;
          if(score<acceptedScore){accepted=candidate;acceptedScore=score;}
        }
        if(!accepted){
          const reason=failedApplianceAccess?'冰箱或廚具前方操作空間不足':failedAccess?'設備前方使用／進出空間不足，請調整位置或縮小設備':failedOverlap?'與其他家具位置衝突或必要使用間距不足':failedDoor?'需要保留房門開啟及出入口空間':failedWindow?'會遮擋窗戶或採光':failedBounds?'房間尺寸不足，家具超出分區':'找不到合適的擺放位置';
          placementIssues.push(room.name+'｜'+template.name+'：'+reason);
          continue;
        }
        placed.push(accepted);
        if(template.kind==='desk'){
          const rotated=accepted.rotation===90;
          const chair:FurnitureItem={id:crypto.randomUUID(),name:'智慧配置｜'+room.name+'｜書桌椅',kind:'chair',x:accepted.x+(rotated?.72:0),z:accepted.z+(rotated?0:.72),width:.48,depth:.5,height:.88,rotation:accepted.rotation,color:'#8b7764'};
          if(canPlace(chair,room))placed.push(chair);
        }
        if(template.kind==='dining-table'){
          // Place four chairs as one dining set. Keep 55cm of clear pull-out space
          // between the table edge and each chair footprint; do not leave a partial set.
          const chairPullOut=.55,chairHalf=.25;
          const chairCenterOffset=chairPullOut+chairHalf;
          const chairSpots=[
            {x:accepted.x-accepted.width/2-chairCenterOffset,z:accepted.z,rotation:90},
            {x:accepted.x+accepted.width/2+chairCenterOffset,z:accepted.z,rotation:90},
            {x:accepted.x,z:accepted.z-accepted.depth/2-chairCenterOffset,rotation:0},
            {x:accepted.x,z:accepted.z+accepted.depth/2+chairCenterOffset,rotation:0}
          ];
          const diningChairs:FurnitureItem[]=chairSpots.map(spot=>({
            id:crypto.randomUUID(),name:'智慧配置｜'+room.name+'｜餐椅',kind:'chair',
            x:spot.x,z:spot.z,width:.48,depth:.5,height:.88,rotation:spot.rotation,color:'#8b7764'
          }));
          const groupFits=diningChairs.every(chair=>inside(chair,room)&&!nearDoor(chair,room)&&!nearWindow(chair,room)&&!placed.some(other=>furnitureOverlap(chair,other)))
            &&diningChairs.every((chair,index)=>diningChairs.slice(index+1).every(other=>!furnitureOverlap(chair,other)));
          if(groupFits)placed.push(...diningChairs);
          else placementIssues.push(room.name+'｜餐桌組：四張餐椅與 55cm 拉椅空間無法完整容納，請調整餐桌尺寸或房間分區');
        }
        if(template.kind==='bed'){
          // Treat the bed and its two bedside tables as one coordinated group.
          // Local X is the bed's left/right axis; local -Z is the headboard side.
          const angle=accepted.rotation*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle);
          const sideItems:FurnitureItem[]=[-1,1].map(sign=>{
            const localX=sign*(accepted.width/2+.28),localZ=-accepted.depth*.28;
            return{
              id:crypto.randomUUID(),name:'智慧配置｜'+room.name+'｜床頭櫃',kind:'box' as FurnitureKind,
              x:accepted.x+localX*cos+localZ*sin,
              z:accepted.z-localX*sin+localZ*cos,
              width:.42,depth:.42,height:.48,rotation:accepted.rotation,color:'#b99e80'
            };
          });
          const groupFits=sideItems.every(side=>inside(side,room)&&!nearDoor(side,room)&&!nearWindow(side,room)&&!placed.some(other=>furnitureOverlap(side,other)))
            &&!furnitureOverlap(sideItems[0],sideItems[1]);
          if(groupFits)placed.push(...sideItems);
          else placementIssues.push(room.name+'｜床頭櫃：床位可放置，但兩側床頭櫃無法成對安排，已保留床位並略過床頭櫃。');
        }
        if(template.kind==='sofa'){
          const plant:FurnitureItem={id:crypto.randomUUID(),name:'智慧配置｜'+room.name+'｜室內植栽',kind:'plant',x:room.x+room.width*.38,z:room.z+room.depth*.38,width:.5,depth:.5,height:1.25,rotation:0,color:'#638b62'};
          if(canPlace(plant,room))placed.push(plant);
        }
      }
    }
    const added=placed.length-manual.length;setFurnitureItems(placed);setStyleMode('furnished');setLayoutWarnings(['智慧配置完成：新增 '+added+' 件家具。原有手動家具已保留。',...placementIssues.slice(0,20),...(placementIssues.length>20?['另有 '+(placementIssues.length-20)+' 項配置問題未顯示。']:[])]);
  };

  const duplicateSelectedFurniture=()=>{
    const roomLeft=-roomWidth/2,roomRight=roomWidth/2,roomBack=-roomDepth/2,roomFront=roomDepth/2;
    const copies=selectedFurniture.slice(0,60-furnitureItems.length).map((item,index)=>clampFurnitureToFloor({...item,id:crypto.randomUUID(),name:`${item.name} 複本`,x:item.x+.35+(index%3)*.12,z:item.z+.35},roomWidth,roomDepth));
    setFurnitureItems(items=>[...items,...copies]);setSelectedFurnitureIds(copies.map(item=>item.id));
  };
  const mirrorSelectedFurniture=()=>{
    if(!selectedFurniture.length)return;
    const center=selectedFurniture.reduce((sum,item)=>sum+item.x,0)/selectedFurniture.length;
    setFurnitureItems(items=>{const mirrored=items.filter(item=>selectedFurnitureIds.includes(item.id)).map(item=>({...item,x:2*center-item.x,rotation:(360-item.rotation)%360}));const adjusted=clampFurnitureGroupToFloor(mirrored,roomWidth,roomDepth);const byId=new Map(adjusted.map(item=>[item.id,item] as const));return items.map(item=>byId.get(item.id)??item);});
  };
  const moveSelectedFurniture=(dx:number,dz:number)=>{
    if(!selectedFurniture.length)return;
    setFurnitureItems(items=>{const moved=items.filter(item=>selectedFurnitureIds.includes(item.id)).map(item=>({...item,x:Math.round((item.x+dx)*10)/10,z:Math.round((item.z+dz)*10)/10}));const adjusted=clampFurnitureGroupToFloor(moved,roomWidth,roomDepth);const byId=new Map(adjusted.map(item=>[item.id,item] as const));return items.map(item=>byId.get(item.id)??item);});
  };
  const moveFurniture=(id:string,x:number,z:number)=>setFurnitureItems(items=>items.map(item=>item.id===id?clampFurnitureToFloor({...item,x,z},roomWidth,roomDepth):item));
  const addCurtainAtWindow=()=>{
    const horizontal=windowSide==='north'||windowSide==='south';
    const span=horizontal?roomWidth:roomDepth;
    const width=Math.min(windowWidth+.36,Math.max(.6,span-.3));
    const center=-span/2+windowOffset*span;
    const item:FurnitureItem={
      id:crypto.randomUUID(),name:'窗戶專用窗簾',kind:'curtain',
      x:horizontal?center:(windowSide==='west'?-roomWidth/2+.13:roomWidth/2-.13),
      z:horizontal?(windowSide==='north'?-roomDepth/2+.13:roomDepth/2-.13):center,
      width:horizontal?width:.16,depth:horizontal?.16:width,height:2.35,
      rotation:horizontal?0:90,color:'#d8d1c5'
    };
    setFurnitureItems(items=>[...items,item]);
    setSelectedFurnitureIds([item.id]);
    setStyleMode('furnished');
    setNotice('已依目前窗戶牆面、位置與寬度加入窗簾；可再拖曳微調。');
  };
  const [selectedRoomId,setSelectedRoomId]=useState('');
  const focusRoom=rooms.find(room=>room.id===selectedRoomId)??null;
  const fileRef=useRef<HTMLInputElement>(null);
  const projectFileRef=useRef<HTMLInputElement>(null);
  const activeLines=useMemo(()=>analysis?analysis.lines.filter((_,index)=>approvedLineIndexes.includes(index)):restoredLines,[analysis,approvedLineIndexes,restoredLines]);
  const calibrationLine=activeLines[Number(calibrationLineIndex)]??null;
  const calibrationAxisSpan=calibrationLine?.axis==='horizontal'?planBounds.right-planBounds.left:planBounds.bottom-planBounds.top;
  const calibrationLineOverlap=calibrationLine?Math.max(0,Math.min(calibrationLine.end,calibrationLine.axis==='horizontal'?planBounds.right:planBounds.bottom)-Math.max(calibrationLine.start,calibrationLine.axis==='horizontal'?planBounds.left:planBounds.top)):0;
  const calibrationFraction=calibrationLine&&calibrationAxisSpan>0?calibrationLineOverlap/calibrationAxisSpan:0;
  const calibrationEstimate=calibrationFraction>.02?calibrationKnownLength/calibrationFraction:NaN;

  useEffect(()=>{
    try{
      const raw=localStorage.getItem('wangjin-ai-home-session-v1');
      if(raw){
        const data=JSON.parse(raw);
        if(data?.app==='WANGJIN AI HOME'){
          if(typeof data.projectName==='string')setProjectName(data.projectName);
          if(Number.isFinite(data.roomWidth)&&data.roomWidth>=2&&data.roomWidth<=40)setRoomWidth(data.roomWidth);
          if(Number.isFinite(data.roomDepth)&&data.roomDepth>=2&&data.roomDepth<=40)setRoomDepth(data.roomDepth);
          if(data.styleMode==='furnished'||data.styleMode==='basic')setStyleMode(data.styleMode);
          if(['oak','light','stone'].includes(data.surfaceMode))setSurfaceMode(data.surfaceMode);
          if(['day','evening','night'].includes(data.lightingMode))setLightingMode(data.lightingMode);
          if(data.view==='walk'||data.view==='dollhouse')setView(data.view);
          setCeiling(Boolean(data.ceiling));
          if(Array.isArray(data.rooms))setRooms(data.rooms.filter((r:RoomZone)=>r&&typeof r.id==='string'&&typeof r.name==='string'&&[r.x,r.z,r.width,r.depth].every(Number.isFinite)&&r.width>0&&r.depth>0).slice(0,12).map((r:RoomZone)=>({...r,type:r.type&&['living','bedroom','dining','kitchen','bathroom','study','other'].includes(r.type)?r.type:inferRoomType(r.name),doorHinge:r.doorHinge==='right'?'right':'left',doorSwing:r.doorSwing==='out'?'out':'in',doorAngle:Number.isFinite(r.doorAngle)?Math.max(0,Math.min(110,r.doorAngle!)):70,doorOffset:Number.isFinite(r.doorOffset)?Math.max(.15,Math.min(.85,r.doorOffset!)):.5,windowSide:['north','south','east','west','none'].includes(r.windowSide??'')?r.windowSide:undefined,windowOffset:Number.isFinite(r.windowOffset)?Math.max(.1,Math.min(.9,r.windowOffset!)):.5,windowWidth:Number.isFinite(r.windowWidth)?Math.max(.5,Math.min(3,r.windowWidth!)):1.5})));
          if(Array.isArray(data.furnitureItems))setFurnitureItems(data.furnitureItems.filter((f:FurnitureItem)=>f&&typeof f.id==='string'&&typeof f.name==='string'&&[f.x,f.z,f.width,f.depth,f.height,f.rotation].every(Number.isFinite)&&f.width>0&&f.depth>0&&f.height>0).slice(0,60).map((f:FurnitureItem)=>({...f,kind:f.kind&&FURNITURE_CATALOG.some(p=>p.kind===f.kind)?f.kind:'box'})));
          if(Array.isArray(data.lines))setRestoredLines(data.lines.filter((v:PlanLine)=>v&&(v.axis==='horizontal'||v.axis==='vertical')&&[v.position,v.start,v.end,v.strength].every(Number.isFinite)&&v.position>=0&&v.position<=1&&v.start>=0&&v.end<=1&&v.start<v.end));
          if(['north','south','east','west'].includes(data.doorSide))setDoorSide(data.doorSide);
          if(Number.isFinite(data.doorOffset))setDoorOffset(data.doorOffset);
          if(Number.isFinite(data.doorWidth))setDoorWidth(data.doorWidth);
          if(['north','south','east','west'].includes(data.windowSide))setWindowSide(data.windowSide);
          if(Number.isFinite(data.windowOffset))setWindowOffset(data.windowOffset);
          if(Number.isFinite(data.windowWidth))setWindowWidth(data.windowWidth);
          if(data.planBounds&&[data.planBounds.left,data.planBounds.right,data.planBounds.top,data.planBounds.bottom].every(Number.isFinite)&&data.planBounds.left>=0&&data.planBounds.top>=0&&data.planBounds.right<=1&&data.planBounds.bottom<=1&&data.planBounds.right-data.planBounds.left>=.2&&data.planBounds.bottom-data.planBounds.top>=.2)setPlanBounds(data.planBounds);
          setLastSaved(typeof data.savedAt==='string'?data.savedAt:'上次工作階段');
          setNotice('已恢復上次工作階段，正在檢查本機保存的家配圖…');
        }
      }
    }catch{localStorage.removeItem('wangjin-ai-home-session-v1');}
    setSessionReady(true);
  },[]);
  useEffect(()=>{
    if(!sessionReady)return;
    let cancelled=false;
    loadPlanImage().then(saved=>{
      if(cancelled||!saved)return;
      const url=URL.createObjectURL(saved.blob);
      setImageUrl(old=>{if(old)URL.revokeObjectURL(old);return url;});
      setFileName(saved.name||'已恢復的家配圖');
      const image=new Image();
      image.onload=()=>{
        if(cancelled)return;
        void (async()=>{try{setNotice('正在使用 AI 模型重新辨識家配圖…');const result=await analyzePlanImageDfine(image,setNotice);if(cancelled)return;const bounds=derivePlanBounds(result);const nextDepth=Math.max(2,Math.min(40,10*(bounds.bottom-bounds.top)/(bounds.right-bounds.left)));setRoomWidth(10);setRoomDepth(nextDepth);setPlanBounds(bounds);setAnalysis(result);setApprovedLineIndexes(result.lines.map((_,index)=>index));setRestoredLines([]);setRooms(buildAutomaticRooms(result,10,nextDepth,bounds));setFurnitureItems([]);setNotice(result.lines.length?'AI 已擷取 '+result.lines.length+' 段牆線，並自動配置 '+result.roomCandidates.length+' 個空間候選；未辨識部分不會補造牆體。':'沒有擷取到可信牆線，停止生成虛構格局。');}catch(error){console.error('WANGJIN restored AI floor-plan analysis failed',error);if(!cancelled)setNotice('AI 格局模型載入或分析失敗：'+(error instanceof Error?error.message:String(error))+'。請重新上傳家配圖。');}})();
      };
      image.onerror=()=>{if(!cancelled)setNotice('本機家配圖無法讀取，請重新上傳。');};
      image.src=url;
    }).catch(()=>{if(!cancelled)setNotice('工作階段已恢復；找不到可讀取的本機家配圖，請重新上傳。');});
    return()=>{cancelled=true;};
  },[sessionReady]);
  useEffect(()=>{
    if(!sessionReady)return;
    const savedAt=new Date().toLocaleString('zh-TW',{hour12:false});
    const data={app:'WANGJIN AI HOME',projectName,roomWidth,roomDepth,styleMode,surfaceMode,lightingMode,view,ceiling,lines:activeLines,rooms,furnitureItems,doorSide,doorOffset,doorWidth,windowSide,windowOffset,windowWidth,planBounds,savedAt};
    try{localStorage.setItem('wangjin-ai-home-session-v1',JSON.stringify(data));setLastSaved(savedAt);}catch{setNotice('瀏覽器儲存空間不足；請匯出 JSON 備份專案。');}
  },[sessionReady,projectName,roomWidth,roomDepth,styleMode,view,ceiling,lightingMode,activeLines,doorSide,doorOffset,doorWidth,windowSide,windowOffset,windowWidth,planBounds,rooms,furnitureItems,surfaceMode]);
  const clearLocalSession=()=>{
    localStorage.removeItem('wangjin-ai-home-session-v1');
    setProjectName('我的第一個 3D 空間');setRoomWidth(10);setRoomDepth(8);
    setStyleMode('basic');setSurfaceMode('oak');setLightingMode('day');setView('dollhouse');setCeiling(false);
    setDoorSide('south');setDoorOffset(.5);setDoorWidth(.9);
    setWindowSide('north');setWindowOffset(.5);setWindowWidth(1.5);setPlanBounds(DEFAULT_PLAN_BOUNDS);
    setRestoredLines([]);setAnalysis(null);setApprovedLineIndexes([]);setRooms([]);setFurnitureItems([]);setSelectedRoomId('');setImageUrl('');setFileName('');
    void deletePlanImage().catch(()=>setNotice('設定已重設，但本機圖片清除失敗。'));
    setNotice('工作階段與本機家配圖已重設；新的預設工作階段將重新儲存。');
  };

  const upload=(file?:File)=>{
    if(!file)return;
    if(!file.type.startsWith('image/')){setNotice('請選擇 JPG、PNG 或 WebP 圖片。');return;}
    if(file.size>15*1024*1024){setNotice('圖片請小於 15 MB。');return;}
    void savePlanImage(file).catch(()=>setNotice('圖片已載入，但瀏覽器無法保存原圖；請保留原始檔備份。'));
    const url=URL.createObjectURL(file); setImageUrl(old=>{if(old)URL.revokeObjectURL(old);return url;}); setFileName(file.name); setAnalysis(null); setApprovedLineIndexes([]); setRestoredLines([]); setAnalyzing(true); setNotice('家配圖已載入，正在啟動 AI 格局辨識…');
    const image = new Image();
    image.onload = async () => {
      try {
        const result = await analyzePlanImageDfine(image,setNotice);
        const bounds=derivePlanBounds(result);
        const nextDepth=Math.max(2,Math.min(40,10*(bounds.bottom-bounds.top)/(bounds.right-bounds.left)));
        setRoomWidth(10);setRoomDepth(nextDepth);setPlanBounds(bounds);
        setAnalysis(result);
        setApprovedLineIndexes(result.lines.map((_,index)=>index));
        setRooms(buildAutomaticRooms(result,10,nextDepth,bounds));
        setFurnitureItems([]);
        setSelectedRoomId('');
        setNotice(result.lines.length
          ? 'AI 已擷取 '+result.lines.length+' 段牆線並直接生成 3D；請檢查模型與原圖對齊情況。'
          : 'AI 未擷取到可信牆線，沒有生成虛構格局。');
      } catch (error) {
        console.error('WANGJIN AI floor-plan analysis failed', error);
        setNotice('AI 格局辨識失敗：'+(error instanceof Error?error.message:'未知錯誤')+'。請稍後重試。');
      } finally { setAnalyzing(false); }
    };
    image.onerror = () => { setAnalyzing(false); setNotice('圖片讀取失敗，請重新上傳。'); };
    image.src = url;
  };
  useEffect(()=>()=>{if(imageUrl)URL.revokeObjectURL(imageUrl);},[imageUrl]);

  const exportProject=()=>{
    const data={app:'WANGJIN AI HOME',version:'0.4.0',projectName,fileName,styleMode,surfaceMode,lightingMode,view,ceiling,planImageBounds:planBounds,roomDimensionsMeters:{width:roomWidth,depth:roomDepth,height:3.1},openings:{door:{side:doorSide,offset:doorOffset,width:doorWidth,height:2.1},window:{side:windowSide,offset:windowOffset,width:windowWidth,sillHeight:.9,topHeight:2.1}},sourceImageSize:analysis?{width:analysis.width,height:analysis.height}:null,approvedWallLines:activeLines,rooms,furnitureItems,disclaimer:'概念牆體由影像線段候選投影，非施工圖或精準掃描重建。'};
    const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'});
    const url=URL.createObjectURL(blob); const a=document.createElement('a');a.href=url;a.download='wangjin-home-project.json';a.click();URL.revokeObjectURL(url);
    setNotice('專案設定 JSON 已匯出。');
  };
  const importProject=(file?:File)=>{
    if(!file)return;
    if(file.size>2*1024*1024){setNotice('專案 JSON 請小於 2 MB。');return;}
    const reader=new FileReader();
    reader.onload=()=>{
      try{
        const data=JSON.parse(String(reader.result));
        if(data.app!=='WANGJIN AI HOME'||!Array.isArray(data.approvedWallLines))throw new Error('格式不符');
        const width=Number(data.roomDimensionsMeters?.width),depth=Number(data.roomDimensionsMeters?.depth);
        if(!Number.isFinite(width)||!Number.isFinite(depth)||width<2||width>40||depth<2||depth>40)throw new Error('尺寸不正確');
        const lines:PlanLine[]=data.approvedWallLines.filter((line:unknown)=>{const v=line as PlanLine;return v&&(v.axis==='horizontal'||v.axis==='vertical')&&[v.position,v.start,v.end,v.strength].every(Number.isFinite)&&v.position>=0&&v.position<=1&&v.start>=0&&v.end<=1&&v.start<v.end;});
        setProjectName(typeof data.projectName==='string'?data.projectName:'匯入的 3D 空間');
        setRoomWidth(width);setRoomDepth(depth);
        const bounds=data.planImageBounds;if(bounds&&[bounds.left,bounds.right,bounds.top,bounds.bottom].every(Number.isFinite)&&bounds.left>=0&&bounds.top>=0&&bounds.right<=1&&bounds.bottom<=1&&bounds.right-bounds.left>=.2&&bounds.bottom-bounds.top>=.2)setPlanBounds(bounds);else setPlanBounds(DEFAULT_PLAN_BOUNDS);
        setStyleMode(data.styleMode==='furnished'?'furnished':'basic');setSurfaceMode(['oak','light','stone'].includes(data.surfaceMode)?data.surfaceMode:'oak');
        setView(data.view==='walk'?'walk':'dollhouse');setCeiling(Boolean(data.ceiling));
        setDoorSide(['north','south','east','west'].includes(data.openings?.door?.side)?data.openings.door.side:'south');
        setDoorOffset(Math.min(.9,Math.max(.1,Number(data.openings?.door?.offset)||.5)));
        setDoorWidth(Math.min(2,Math.max(.6,Number(data.openings?.door?.width)||.9)));
        setWindowSide(['north','south','east','west'].includes(data.openings?.window?.side)?data.openings.window.side:'north');
        setWindowOffset(Math.min(.9,Math.max(.1,Number(data.openings?.window?.offset)||.5)));
        setWindowWidth(Math.min(3,Math.max(.5,Number(data.openings?.window?.width)||1.5)));
        setAnalysis(null);setApprovedLineIndexes([]);setRestoredLines(lines);const importedRooms=Array.isArray(data.rooms)?data.rooms.filter((r:RoomZone)=>r&&typeof r.id==='string'&&typeof r.name==='string'&&[r.x,r.z,r.width,r.depth].every(Number.isFinite)&&r.width>0&&r.depth>0).slice(0,12).map((r:RoomZone)=>({...r,type:r.type&&['living','bedroom','dining','kitchen','bathroom','study','other'].includes(r.type)?r.type:inferRoomType(r.name),doorHinge:r.doorHinge==='right'?'right':'left',doorAngle:Number.isFinite(r.doorAngle)?Math.max(0,Math.min(110,r.doorAngle!)):70,doorOffset:Number.isFinite(r.doorOffset)?Math.max(.15,Math.min(.85,r.doorOffset!)):.5,windowSide:['north','south','east','west','none'].includes(r.windowSide??'')?r.windowSide:undefined,windowOffset:Number.isFinite(r.windowOffset)?Math.max(.1,Math.min(.9,r.windowOffset!)):.5,windowWidth:Number.isFinite(r.windowWidth)?Math.max(.5,Math.min(3,r.windowWidth!)):1.5})):[];setRooms(importedRooms);const importedFurniture=Array.isArray(data.furnitureItems)?data.furnitureItems.filter((f:FurnitureItem)=>f&&typeof f.id==='string'&&typeof f.name==='string'&&[f.x,f.z,f.width,f.depth,f.height,f.rotation].every(Number.isFinite)&&f.width>0&&f.depth>0&&f.height>0).slice(0,60):[];setFurnitureItems(importedFurniture);setSelectedRoomId('');
        setNotice('專案設定已匯入；原始家配圖未包含在 JSON 中，請重新上傳圖片以顯示圖面。');
      }catch{setNotice('無法匯入：請選擇由 WANGJIN AI HOME 匯出的有效專案 JSON。');}
    };
    reader.onerror=()=>setNotice('專案檔讀取失敗，請再試一次。');
    reader.readAsText(file);
  };

  return <main className="app-shell">
    <header className="topbar">
      <a className="brand" href="#"><span className="brand-mark">W</span><span>WANGJIN <b>AI HOME</b><small>SPATIAL DESIGN STUDIO</small></span></a>
      <div className="top-actions"><span className="free-pill"><i/> FREE BROWSER MODE</span><button className="outline-btn" onClick={()=>projectFileRef.current?.click()}><FileUp size={16}/> 匯入</button><button className="outline-btn" onClick={exportProject}><Download size={16}/> 匯出專案</button><input ref={projectFileRef} type="file" accept="application/json,.json" hidden onChange={e=>{importProject(e.target.files?.[0]);e.currentTarget.value='';}}/></div>
    </header>
    <section className="workspace">
      <aside className="sidebar">
        <div className="side-heading"><div><span className="eyebrow">WORKSPACE</span><h1>空間工作室</h1></div><button className="icon-btn" title="說明"><CircleHelp size={18}/></button></div>
        <label className="field-label">專案名稱</label><input className="project-input" value={projectName} onChange={e=>setProjectName(e.target.value)}/>
        <div className="session-status"><span><i/> 本機自動儲存</span><small>{lastSaved ? "最近儲存：" + lastSaved : "尚未儲存"}</small><button type="button" onClick={clearLocalSession}>重設</button></div>
        <div className="section-title">01 / 匯入家配圖</div>
        <button className="upload-zone" onClick={()=>fileRef.current?.click()}>
          {imageUrl?<span className="plan-preview" style={{aspectRatio:analysis?`${analysis.width}/${analysis.height}`:"4/3"}}><img src={imageUrl} alt="已上傳家配圖"/>{analysis&&<svg className="plan-lines" viewBox="0 0 1000 1000" preserveAspectRatio="none" onClick={e=>{e.stopPropagation();e.preventDefault()}} onPointerMove={e=>{const rect=e.currentTarget.getBoundingClientRect();const resize=openingResizeRef.current;if(resize){const side=resize.kind==='door'?doorSide:windowSide;const horizontal=side==='north'||side==='south';const raw=horizontal?(e.clientX-rect.left)/rect.width:(e.clientY-rect.top)/rect.height;const min=horizontal?planBounds.left:planBounds.top;const max=horizontal?planBounds.right:planBounds.bottom;const position=(raw-min)/Math.max(.01,max-min);const offset=resize.kind==='door'?doorOffset:windowOffset;const span=Math.abs(position-offset)*2*(horizontal?roomWidth:roomDepth);const width=Math.max(.6,Math.min(2,span));if(resize.kind==='door')setDoorWidth(width);else setWindowWidth(width);return}const opening=openingDragRef.current;if(opening){const isHorizontal=(opening==='door'?doorSide:windowSide)==='north'||(opening==='door'?doorSide:windowSide)==='south';const raw=isHorizontal?(e.clientX-rect.left)/rect.width:(e.clientY-rect.top)/rect.height;const min=isHorizontal?planBounds.left:planBounds.top;const max=isHorizontal?planBounds.right:planBounds.bottom;const value=(raw-min)/Math.max(.01,max-min);const offset=Math.max(.05,Math.min(.95,value));if(opening==='door')setDoorOffset(offset);else setWindowOffset(offset);return}const drag=lineDragRef.current;if(!drag)return;const line=analysis.lines[drag.index];if(!line)return;const positionValue=line.axis==='horizontal'?(e.clientY-rect.top)/rect.height:(e.clientX-rect.left)/rect.width;const endpointValue=line.axis==='horizontal'?(e.clientX-rect.left)/rect.width:(e.clientY-rect.top)/rect.height;const snap=(value:number,targets:number[])=>{const nearest=targets.reduce((best,target)=>Math.abs(target-value)<Math.abs(best-value)?target:best,value);return Math.abs(nearest-value)<=.012?nearest:value};setAnalysis(current=>current?({...current,lines:current.lines.map((item,i)=>{if(i!==drag.index)return item;const peers=current.lines.filter((_,j)=>j!==drag.index);if(drag.mode==='move'){const targets=[planBounds.left,planBounds.right,...peers.filter(p=>p.axis===item.axis).map(p=>p.position)];return {...item,position:Math.max(0,Math.min(1,snap(positionValue,targets)))}}const targets=[0,1,...(item.axis==='horizontal'?[planBounds.left,planBounds.right]:[planBounds.top,planBounds.bottom]),...peers.flatMap(p=>p.axis===item.axis?[p.start,p.end]:[p.position])];const snapped=snap(endpointValue,targets);if(drag.mode==='start')return {...item,start:Math.max(0,Math.min(item.end-.02,snapped))};return {...item,end:Math.min(1,Math.max(item.start+.02,snapped))}})}):current)}} onPointerUp={()=>{lineDragRef.current=null;openingDragRef.current=null;openingResizeRef.current=null}} onPointerCancel={()=>{lineDragRef.current=null;openingDragRef.current=null;openingResizeRef.current=null}}><rect x="0" y="0" width="1000" height="1000" fill="#15283a" fillOpacity=".12" pointerEvents="none"/><rect x={planBounds.left*1000} y={planBounds.top*1000} width={(planBounds.right-planBounds.left)*1000} height={(planBounds.bottom-planBounds.top)*1000} fill="none" stroke="#58b9a2" strokeWidth="5" strokeDasharray="15 9" vectorEffect="non-scaling-stroke" pointerEvents="none"/><rect x={planBounds.left*1000} y={planBounds.top*1000} width={(planBounds.right-planBounds.left)*1000} height={(planBounds.bottom-planBounds.top)*1000} fill="#58b9a2" fillOpacity=".035" pointerEvents="none"/>{analysis.lines.map((line,i)=>{const color=approvedLineIndexes.includes(i)?'#ef6b43':'#e0a33b';const begin=(mode:'move'|'start'|'end')=>(e:React.PointerEvent<SVGElement>)=>{e.preventDefault();e.stopPropagation();lineDragRef.current={index:i,mode,pointerId:e.pointerId};e.currentTarget.ownerSVGElement?.setPointerCapture(e.pointerId)};return <g key={i}><line x1={line.axis==='horizontal'?line.start*1000:line.position*1000} x2={line.axis==='horizontal'?line.end*1000:line.position*1000} y1={line.axis==='horizontal'?line.position*1000:line.start*1000} y2={line.axis==='horizontal'?line.position*1000:line.end*1000} stroke={color} strokeWidth={approvedLineIndexes.includes(i)?9:6} strokeLinecap="round" style={{pointerEvents:'stroke',cursor:'grab',touchAction:'none'}} onPointerDown={begin('move')}/><circle cx={line.axis==='horizontal'?line.start*1000:line.position*1000} cy={line.axis==='horizontal'?line.position*1000:line.start*1000} r="10" fill="#fff" stroke={color} strokeWidth="4" style={{cursor:'ew-resize',touchAction:'none'}} onPointerDown={begin('start')}/><circle cx={line.axis==='horizontal'?line.end*1000:line.position*1000} cy={line.axis==='horizontal'?line.position*1000:line.end*1000} r="10" fill="#fff" stroke={color} strokeWidth="4" style={{cursor:'ew-resize',touchAction:'none'}} onPointerDown={begin('end')}/></g>})}{analysis.openingCandidates.map((candidate,index)=>{const horizontal=candidate.axis==='horizontal';const x1=(horizontal?candidate.start:candidate.position)*1000;const x2=(horizontal?candidate.end:candidate.position)*1000;const y1=(horizontal?candidate.position:candidate.start)*1000;const y2=(horizontal?candidate.position:candidate.end)*1000;const color=candidate.kind==='window'?'#32a6c8':'#ef6b43';return <g key={'ai-opening-'+index} pointerEvents="none"><line x1={x1} y1={y1} x2={x2} y2={y2} stroke={color} strokeWidth="10" strokeLinecap="round" strokeDasharray={candidate.hosted?'none':'8 7'} opacity={candidate.hosted?.95:.45}/><circle cx={(x1+x2)/2} cy={(y1+y2)/2} r="12" fill={color} stroke="#fff" strokeWidth="3"/><text x={(x1+x2)/2+15} y={(y1+y2)/2-13} fill={color} stroke="#15283a" strokeWidth="3" paintOrder="stroke" fontSize="22" fontWeight="700">{candidate.kind==='window'?'AI窗':'AI門'}{candidate.hosted?'':'?'}</text></g>})}{[ {kind:'door' as const,side:doorSide,offset:doorOffset,width:doorWidth,color:'#ef6b43',label:'門'}, {kind:'window' as const,side:windowSide,offset:windowOffset,width:windowWidth,color:'#32a6c8',label:'窗'} ].map(item=>{const horizontal=item.side==='north'||item.side==='south';const min=horizontal?planBounds.left:planBounds.top;const max=horizontal?planBounds.right:planBounds.bottom;const axisSpan=horizontal?roomWidth:roomDepth;const center=min+(max-min)*item.offset;const half=(max-min)*Math.min(item.width,axisSpan*.7)/axisSpan/2;const x=horizontal?center*1000:(item.side==='west'?planBounds.left:planBounds.right)*1000;const y=horizontal?(item.side==='north'?planBounds.top:planBounds.bottom)*1000:center*1000;const a=(center-half)*1000,b=(center+half)*1000;return <g key={item.kind}><line x1={horizontal?a:x} y1={horizontal?y:a} x2={horizontal?b:x} y2={horizontal?y:b} stroke={item.color} strokeWidth="12" strokeLinecap="round" opacity=".9"/><g className="opening-handle" transform={`translate(${x} ${y})`} onPointerDown={e=>{e.preventDefault();e.stopPropagation();openingDragRef.current=item.kind;e.currentTarget.ownerSVGElement?.setPointerCapture(e.pointerId)}}><circle r="17" fill={item.color} fillOpacity=".2" stroke={item.color} strokeWidth="3"/><circle r="6" fill={item.color}/><text x="20" y="-12" fill={item.color} fontSize="24" fontWeight="700">{item.label}</text></g>{[-1,1].map(edge=><circle key={edge} className="opening-resize-handle" cx={horizontal?(edge<0?a:b):x} cy={horizontal?y:(edge<0?a:b)} r="11" fill="#fff" stroke={item.color} strokeWidth="4" onPointerDown={e=>{e.preventDefault();e.stopPropagation();openingResizeRef.current={kind:item.kind,edge:edge as -1|1};e.currentTarget.ownerSVGElement?.setPointerCapture(e.pointerId)}}/>)}</g>})}</svg>}</span>:<><span className="upload-icon"><FileImage size={23}/></span><b>上傳家配圖</b><small>JPG、PNG、WebP · 最大 15 MB</small><span className="upload-cta"><Upload size={15}/> 選擇檔案</span></>}
        </button>
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={e=>upload(e.target.files?.[0])}/>
        {fileName&&<div className="file-meta"><FileImage size={14}/><span>{fileName}</span></div>}
        {analyzing&&<div className="analysis-card"><span className="analysis-pulse"/> <span>{notice}</span></div>}
        {analysis&&<div className="analysis-card">
          <div className="analysis-head"><b>本機圖面分析</b><span className={'confidence confidence-'+analysis.confidence}>{analysis.confidence==='high'?'已驗證':analysis.confidence==='medium'?'待確認':'尚未通過真實家配圖驗證'}</span></div>
          <div className="analysis-stats"><span><b>{analysis.wallSegments?.length??0}</b> 段辨識牆體</span><span><b>{analysis.openingCandidates.filter(item=>item.kind==='door').length}</b> 個門候選</span><span><b>{analysis.openingCandidates.filter(item=>item.kind==='window').length}</b> 個窗候選</span><span><b>{analysis.openingCandidates.filter(item=>item.hosted===true).length}</b> 個已對應牆體</span><span>{analysis.width} × {analysis.height} px</span></div>
          <p>{analysis.note}</p>
          <small>目前使用 D-FINE 三模型辨識牆體、門窗、空間與設備，訓練資料包含韓國建築圖、瑞士住宅圖及合成平面圖。台灣建案家配圖尚未完成專項驗證；辨識輪廓仍可能有漏抓、誤判或空間合併，不可視為施工圖。</small>
          <div className="room-candidate-panel">
            <b>自動辨識的封閉空間候選</b>
            <small>系統依牆體連通與封閉區域推估房間範圍；開放式格局、門洞相連、家具線條仍可能造成合併或誤判。</small>
            {analysis.roomCandidates.length>0&&<button type="button" className="room-candidate-bulk" disabled={rooms.length>=12} onClick={()=>{const boundsWidth=Math.max(.2,planBounds.right-planBounds.left),boundsHeight=Math.max(.2,planBounds.bottom-planBounds.top);const proposed=analysis.roomCandidates.map((candidate,index)=>{const width=Math.max(.8,Math.min(roomWidth*.98,candidate.width/boundsWidth*roomWidth));const depth=Math.max(.8,Math.min(roomDepth*.98,candidate.height/boundsHeight*roomDepth));const centerX=(candidate.x-planBounds.left)/boundsWidth,centerZ=(candidate.y-planBounds.top)/boundsHeight;return {id:crypto.randomUUID(),name:'辨識房間 '+(rooms.length+index+1),x:Math.max(-roomWidth/2+width/2,Math.min(roomWidth/2-width/2,(centerX-.5)*roomWidth)),z:Math.max(-roomDepth/2+depth/2,Math.min(roomDepth/2-depth/2,(centerZ-.5)*roomDepth)),width,depth}});const unique=proposed.filter((item,index)=>{const overlaps=(other:{x:number;z:number;width:number;depth:number})=>{const ix=Math.max(0,Math.min(item.x+item.width/2,other.x+other.width/2)-Math.max(item.x-item.width/2,other.x-other.width/2));const iz=Math.max(0,Math.min(item.z+item.depth/2,other.z+other.depth/2)-Math.max(item.z-item.depth/2,other.z-other.depth/2));const intersection=ix*iz;const union=item.width*item.depth+other.width*other.depth-intersection;return union>0&&intersection/union>.55};return !rooms.some(overlaps)&&!proposed.slice(0,index).some(overlaps)}).slice(0,12-rooms.length);if(!unique.length){setNotice('沒有可新增的房間候選；可能已存在相同分區，或房間數已達上限。');return}setRooms(current=>[...current,...unique]);setSelectedRoomId(unique[unique.length-1].id);setNotice('已批次加入 '+unique.length+' 個房間候選，請逐一檢查位置與尺寸。')}}>加入所有未重複封閉空間（最多 12 間）</button>}
            {analysis.roomCandidates.length===0?<small>目前沒有可靠的封閉空間；系統不會把牆線矩形硬猜成房間。</small>:analysis.roomCandidates.map((candidate,index)=><div className="room-candidate" key={index}>
              <span>候選 {index+1} · 約 {(candidate.width/Math.max(.2,planBounds.right-planBounds.left)*roomWidth).toFixed(2)} × {(candidate.height/Math.max(.2,planBounds.bottom-planBounds.top)*roomDepth).toFixed(2)} m · 圖面比例 {Math.round(candidate.width*100)}% × {Math.round(candidate.height*100)}% · 封閉區域分數 {Math.round(candidate.score*100)}%{candidate.adjacentTo?.length?' · 相鄰候選：'+candidate.adjacentTo.map(i=>i+1).join('、'):' · 未偵測到共邊候選'}</span>
              <button type="button" disabled={rooms.length>=12} onClick={()=>{const boundsWidth=Math.max(.2,planBounds.right-planBounds.left),boundsHeight=Math.max(.2,planBounds.bottom-planBounds.top);const width=Math.max(.8,Math.min(roomWidth*.98,candidate.width/boundsWidth*roomWidth));const depth=Math.max(.8,Math.min(roomDepth*.98,candidate.height/boundsHeight*roomDepth));const centerX=(candidate.x-planBounds.left)/boundsWidth,centerZ=(candidate.y-planBounds.top)/boundsHeight;const room={id:crypto.randomUUID(),name:'辨識房間 '+(rooms.length+1),x:Math.max(-roomWidth/2+width/2,Math.min(roomWidth/2-width/2,(centerX-.5)*roomWidth)),z:Math.max(-roomDepth/2+depth/2,Math.min(roomDepth/2-depth/2,(centerZ-.5)*roomDepth)),width,depth};setRooms(current=>[...current,room].slice(0,12));setSelectedRoomId(room.id);setNotice('已加入封閉空間候選，請確認位置與尺寸。');}}>加入房間</button>
            </div>)}
          </div>
          <div className="room-candidate-panel opening-candidate-panel">
            <b>門窗辨識結果（成功對位者自動套用）</b>
            <small>已成功對位到牆體的門窗會直接切入 3D；無法確認牆體位置的候選不會擅自切牆，避免生成錯誤洞口。</small>
            {analysis.openingCandidates.length===0?<small>目前沒有足夠特徵的開口候選，可在下方手動設定門窗。</small>:analysis.openingCandidates.map((candidate,index)=>{
              const horizontal=candidate.axis==='horizontal';
              const min=horizontal?planBounds.left:planBounds.top,max=horizontal?planBounds.right:planBounds.bottom;
              const side=candidate.side??(candidate.position<=min+.06?(horizontal?'north':'west'):candidate.position>=max-.06?(horizontal?'south':'east'):null);
              const boundsSpan=Math.max(.2,max-min);
              const span=horizontal?roomWidth:roomDepth;
              const openingSize=Math.max(.1,candidate.gap/boundsSpan*span);
              const offset=Math.max(.05,Math.min(.95,((candidate.start+candidate.end)/2-min)/boundsSpan));
              const canApply=Boolean(side);
              const widthLabel=openingSize.toFixed(2)+' m（估算）';
              const candidateKind=candidate.kind;
              return <div className="room-candidate opening-candidate" key={index}>
                <span>候選 {index+1} · {candidateKind==='door'?'AI 判定：門':candidateKind==='window'?'AI 判定：窗':'類型未確認'} · {candidate.hosted?'已對位牆體':(side?({north:'北側',south:'南側',east:'東側',west:'西側'}[side]):'室內牆線')} · {widthLabel}</span>
                {candidate.hosted?<small>已對位至牆段 {(candidate.hostWallIndex??0)+1}，3D 模型已自動保留此開口。</small>:canApply?<div className="opening-candidate-actions">
                  {(!candidateKind||candidateKind==='door')&&<button type="button" disabled={side===doorSide||openingSize<.35} onClick={()=>{setDoorSide(side!);setDoorOffset(Math.max(.1,Math.min(.9,offset)));setDoorWidth(Math.max(.6,Math.min(2,openingSize)));setNotice('已將門候選位置套用為外牆入口門，請在 3D 畫面確認。');}}>套用入口門</button>}
                  {(!candidateKind||candidateKind==='window')&&<button type="button" disabled={side===windowSide||openingSize<.45} onClick={()=>{setWindowSide(side!);setWindowOffset(Math.max(.1,Math.min(.9,offset)));setWindowWidth(Math.max(.5,Math.min(3,openingSize)));setNotice('已將窗戶候選位置套用為外牆窗戶，請在 3D 畫面確認。');}}>套用窗戶</button>}
                </div>:<small>未找到可信的對應牆體，尚未切割 3D 牆面，以避免錯誤洞口。</small>}
              </div>;
            })}
          </div>
        </div>}
        {analysis&&<div className="line-editor">
          <div className="line-editor-head"><b>04 / 牆線採用設定</b><span>{approvedLineIndexes.length} / {analysis.lines.length} 已採用 · 橫 {analysis.lines.filter(line=>line.axis==='horizontal').length} · 直 {analysis.lines.filter(line=>line.axis==='vertical').length}</span></div>
          <p>自動房間輪廓已先建立 3D 區域；線段清單僅供進階校正，不是必要操作。</p>
          <div className="line-list">{analysis.lines.map((line,index)=><label className="line-item" key={index}>
            <input type="checkbox" checked={approvedLineIndexes.includes(index)} onChange={e=>setApprovedLineIndexes(current=>e.target.checked?[...current,index]:current.filter(value=>value!==index))}/>
            <span className={line.axis==='horizontal'?'axis-tag axis-h':'axis-tag axis-v'}>{line.axis==='horizontal'?'橫':'直'}</span>
            <span>線段 {index+1}</span><small>{Math.round(line.start*100)}–{Math.round(line.end*100)}%</small>
            <div className="wall-line-tuning" onClick={e=>e.stopPropagation()}>
              <div>位置 {Math.round(line.position*100)}%<input aria-label={`線段 ${index+1} 位置`} type="range" min="0" max="100" value={Math.round(line.position*100)} onChange={e=>setAnalysis(current=>current?({...current,lines:current.lines.map((item,i)=>i===index?{...item,position:Number(e.target.value)/100}:item)}):current)}/></div>
              <div>起點 {Math.round(line.start*100)}%<input aria-label={`線段 ${index+1} 起點`} type="range" min="0" max={Math.max(1,Math.floor((line.end-.02)*100))} value={Math.round(line.start*100)} onChange={e=>setAnalysis(current=>current?({...current,lines:current.lines.map((item,i)=>i===index?{...item,start:Math.min(Number(e.target.value)/100,item.end-.02)}:item)}):current)}/></div>
              <div>終點 {Math.round(line.end*100)}%<input aria-label={`線段 ${index+1} 終點`} type="range" min={Math.min(99,Math.ceil((line.start+.02)*100))} max="100" value={Math.round(line.end*100)} onChange={e=>setAnalysis(current=>current?({...current,lines:current.lines.map((item,i)=>i===index?{...item,end:Math.max(Number(e.target.value)/100,item.start+.02)}:item)}):current)}/></div>
            </div>
          </label>)}</div>
        </div>}
        <div className="section-title">02 / 尺寸校正（公尺）</div>
        <div className="dimension-panel">
          <label>空間寬度<input type="number" min="2" max="40" step="0.1" value={roomWidth} onChange={e=>setRoomWidth(Math.min(40,Math.max(2,Number(e.target.value)||2)))}/></label>
          <label>空間深度<input type="number" min="2" max="40" step="0.1" value={roomDepth} onChange={e=>setRoomDepth(Math.min(40,Math.max(2,Number(e.target.value)||2)))}/></label>
          <small>依現場或圖面標註輸入整體空間估計尺寸；調整後會同步改變 3D 比例。預設值只是起始參考。</small>
        </div>
        <div className="section-title">02-1 / 圖面範圍校正</div>
        <div className="calibration-panel">
          <p>先調整分析框排除留白，再選一段圖面上有標註實際尺寸的牆線，輸入其公尺長度，即可校正對應方向的整體比例。請選完整且確認長度的直線；辨識線段仍可能含誤差。</p>
          <div className="scale-calibration">
            <label>已知尺寸參考牆線<select value={calibrationLineIndex} onChange={e=>setCalibrationLineIndex(e.target.value)} disabled={!activeLines.length}>{activeLines.map((line,index)=><option key={index} value={String(index)}>{index+1}. {line.axis==='horizontal'?'橫向':'縱向'}線 · 線段長 {((line.end-line.start)*100).toFixed(1)}%</option>)}</select></label>
            <label>這段牆線實際長度（公尺）<input type="number" min="0.5" max="40" step="0.1" value={calibrationKnownLength} onChange={e=>setCalibrationKnownLength(Number(e.target.value))}/></label>
            <div className="calibration-preview">
              <span>校正方向</span><b>{calibrationLine?(calibrationLine.axis==='horizontal'?'整體空間寬度':'整體空間深度'):'尚未選取參考線'}</b>
              <span>參考線占分析範圍</span><b>{calibrationLine&&calibrationFraction>0?(calibrationFraction*100).toFixed(1)+'%':'—'}</b>
              <span>校正後整體尺寸估算</span><strong>{Number.isFinite(calibrationEstimate)?calibrationEstimate.toFixed(2)+' m':'請選擇有效線段'}</strong>
            </div>
            <button type="button" disabled={!calibrationLine||!Number.isFinite(calibrationKnownLength)||calibrationKnownLength<.5||calibrationKnownLength>40||!Number.isFinite(calibrationEstimate)||calibrationEstimate<2||calibrationEstimate>40} onClick={()=>{if(!calibrationLine||!Number.isFinite(calibrationEstimate)){setNotice('請選擇位於分析範圍內的有效參考線段。');return}if(calibrationLine.axis==='horizontal')setRoomWidth(calibrationEstimate);else setRoomDepth(calibrationEstimate);setNotice((calibrationLine.axis==='horizontal'?'已依參考線校正空間寬度為 ':'已依參考線校正空間深度為 ')+calibrationEstimate.toFixed(2)+' 公尺；房間與家具位置不會自動重排，請檢查配置。')}}>套用比例校正</button>
            <small>請輸入圖面上該段牆線的已知實際長度。系統以線段占分析框的比例反推整體寬度或深度；線段超出分析框的部分不列入計算。此為比例估算，請再以另一方向尺寸交叉檢查。</small>
          </div>
          <label>左界 <span>{Math.round(planBounds.left*100)}%</span><input type="range" min="0" max={Math.floor((planBounds.right-.2)*100)} value={Math.round(planBounds.left*100)} onChange={e=>setPlanBounds(v=>({...v,left:Math.min(Number(e.target.value)/100,v.right-.2)}))}/></label>
          <label>右界 <span>{Math.round(planBounds.right*100)}%</span><input type="range" min={Math.ceil((planBounds.left+.2)*100)} max="100" value={Math.round(planBounds.right*100)} onChange={e=>setPlanBounds(v=>({...v,right:Math.max(Number(e.target.value)/100,v.left+.2)}))}/></label>
          <label>上界 <span>{Math.round(planBounds.top*100)}%</span><input type="range" min="0" max={Math.floor((planBounds.bottom-.2)*100)} value={Math.round(planBounds.top*100)} onChange={e=>setPlanBounds(v=>({...v,top:Math.min(Number(e.target.value)/100,v.bottom-.2)}))}/></label>
          <label>下界 <span>{Math.round(planBounds.bottom*100)}%</span><input type="range" min={Math.ceil((planBounds.top+.2)*100)} max="100" value={Math.round(planBounds.bottom*100)} onChange={e=>setPlanBounds(v=>({...v,bottom:Math.max(Number(e.target.value)/100,v.top+.2)}))}/></label>
          <button type="button" onClick={()=>setPlanBounds(DEFAULT_PLAN_BOUNDS)}>重設圖面範圍</button>
        </div>
        <div className="section-title">03 / 門窗開口</div>
        <div className="opening-panel">
          <b>入口門</b>
          <label>所在牆面<select value={doorSide} onChange={e=>setDoorSide(e.target.value)}><option value="north" disabled={windowSide==='north'}>北側</option><option value="south" disabled={windowSide==='south'}>南側</option><option value="east" disabled={windowSide==='east'}>東側</option><option value="west" disabled={windowSide==='west'}>西側</option></select></label>
          <label>沿牆位置<input type="range" min=".1" max=".9" step=".01" value={doorOffset} onChange={e=>setDoorOffset(Number(e.target.value))}/><small>{Math.round(doorOffset*100)}%</small></label>
          <label>門寬（公尺）<input type="number" min=".6" max="2" step=".05" value={doorWidth} onChange={e=>setDoorWidth(Math.min(2,Math.max(.6,Number(e.target.value)||.6)))}/></label>
          <b>窗戶</b>
          <label>所在牆面<select value={windowSide} onChange={e=>setWindowSide(e.target.value)}><option value="north" disabled={doorSide==='north'}>北側</option><option value="south" disabled={doorSide==='south'}>南側</option><option value="east" disabled={doorSide==='east'}>東側</option><option value="west" disabled={doorSide==='west'}>西側</option></select></label>
          <label>沿牆位置<input type="range" min=".1" max=".9" step=".01" value={windowOffset} onChange={e=>setWindowOffset(Number(e.target.value))}/><small>{Math.round(windowOffset*100)}%</small></label>
          <label>窗寬（公尺）<input type="number" min=".5" max="3" step=".05" value={windowWidth} onChange={e=>setWindowWidth(Math.min(3,Math.max(.5,Number(e.target.value)||.5)))}/></label>
          <small>目前可在四面外牆各設定一個門與一個窗；窗台高 0.9 公尺、開口上緣 2.1 公尺，均為概念預設值。</small>
        </div>
        <div className="section-title">06 / 家具編輯</div>
        <div className="room-editor furniture-editor">
          <p>切換至「家具配置」模式後，可直接在 3D 畫面拖曳家具移動，也可調整尺寸、旋轉角度與顏色。家具位置以空間中心為原點。</p>
          <div className="furniture-catalog">
            <b>家具模型庫</b>
            <div className="furniture-catalog-grid">
              {FURNITURE_CATALOG.map(preset=><button type="button" key={preset.kind} disabled={furnitureItems.length>=60} onClick={()=>{const item={...preset,id:crypto.randomUUID(),x:0,z:0,rotation:0};setFurnitureItems(items=>[...items,item]);setSelectedFurnitureIds([item.id]);setStyleMode('furnished');}}><span className={`catalog-icon catalog-${preset.kind}`}/><span>{preset.name}</span></button>)}
            </div>
            <small>選擇家具後會加入 3D 空間，可再調整尺寸、顏色與位置。</small>
          </div>
          <div className="furniture-add-row">
            <button type="button" className="room-add" disabled={furnitureItems.length>=60} onClick={addCurtainAtWindow}>依目前窗戶位置新增窗簾</button>
            <button type="button" className="room-add" disabled={furnitureItems.length>=60} onClick={()=>setFurnitureItems(items=>[...items,{id:crypto.randomUUID(),name:'新家具',kind:'box',x:0,z:0,width:1.2,depth:.7,height:.75,rotation:0,color:'#b8a18a'}])}>＋ 新增自訂家具</button>
            <button type="button" className="room-add" onClick={()=>setStyleMode('furnished')}>切換家具配置</button>
          </div>
          <div className="furniture-bulk-tools">
            <div className="furniture-add-row"><button type="button" className="room-add" onClick={smartArrangeFurniture}>✨ 一鍵智慧配置家具</button><button type="button" className="room-add" onClick={inspectFurnitureLayout}>檢查家具配置與動線</button></div>
            {layoutWarnings.length>0&&<div className="layout-report" role="status"><b>配置檢查結果</b><ul>{layoutWarnings.map((warning,index)=><li key={index}>{warning}</li>)}</ul><small>以家具旋轉後的矩形占地進行幾何檢查；不等同建築法規或實際施工尺寸驗證。</small></div>}

            <div className="room-card-head"><b>多選操作</b><small>已選 {selectedFurnitureIds.length} 件</small></div>
            <div className="furniture-add-row">
              <button type="button" disabled={!selectedFurniture.length||furnitureItems.length>=60} onClick={duplicateSelectedFurniture}>複製所選</button>
              <button type="button" disabled={!selectedFurniture.length} onClick={mirrorSelectedFurniture}>左右鏡像</button>
              <button type="button" disabled={!selectedFurniture.length} onClick={()=>{setFurnitureItems(items=>items.filter(item=>!selectedFurnitureIds.includes(item.id)));setSelectedFurnitureIds([]);}}>刪除所選</button>
            </div>
            <div className="furniture-add-row">
              <button type="button" disabled={!selectedFurniture.length} onClick={()=>moveSelectedFurniture(-.2,0)}>← 整組左移</button>
              <button type="button" disabled={!selectedFurniture.length} onClick={()=>moveSelectedFurniture(.2,0)}>整組右移 →</button>
              <button type="button" disabled={!selectedFurniture.length} onClick={()=>moveSelectedFurniture(0,-.2)}>↑ 整組上移</button>
              <button type="button" disabled={!selectedFurniture.length} onClick={()=>moveSelectedFurniture(0,.2)}>↓ 整組下移</button>
            </div>
            <button type="button" onClick={()=>setSelectedFurnitureIds(selectedFurnitureIds.length===furnitureItems.length?[]:furnitureItems.map(item=>item.id))}>{selectedFurnitureIds.length===furnitureItems.length?'取消全選':'全選家具'}</button>
          </div>
          {furnitureItems.map((item,index)=><div className="room-card" key={item.id}>
            <div className="room-card-head"><label className="furniture-select"><input type="checkbox" checked={selectedFurnitureIds.includes(item.id)} onChange={e=>setSelectedFurnitureIds(ids=>e.target.checked?[...ids,item.id]:ids.filter(id=>id!==item.id))}/> <b>家具 {index+1}</b></label><button type="button" onClick={()=>{setFurnitureItems(items=>items.filter(f=>f.id!==item.id));setSelectedFurnitureIds(ids=>ids.filter(id=>id!==item.id));}}>刪除</button></div>
            <label>名稱<input value={item.name} maxLength={20} onChange={e=>setFurnitureItems(items=>items.map(f=>f.id===item.id?{...f,name:e.target.value}:f))}/></label>
            <div className="room-grid">
              <label>X 位置<input type="number" step=".1" value={item.x} onChange={e=>setFurnitureItems(items=>items.map(f=>f.id===item.id?clampFurnitureToFloor({...f,x:Number(e.target.value)||0},roomWidth,roomDepth):f))}/></label>
              <label>Z 位置<input type="number" step=".1" value={item.z} onChange={e=>setFurnitureItems(items=>items.map(f=>f.id===item.id?clampFurnitureToFloor({...f,z:Number(e.target.value)||0},roomWidth,roomDepth):f))}/></label>
              <label>寬度<input type="number" min=".2" max="8" step=".1" value={item.width} onChange={e=>setFurnitureItems(items=>items.map(f=>f.id===item.id?clampFurnitureToFloor({...f,width:Math.max(.2,Math.min(8,Number(e.target.value)||.2))},roomWidth,roomDepth):f))}/></label>
              <label>深度<input type="number" min=".2" max="8" step=".1" value={item.depth} onChange={e=>setFurnitureItems(items=>items.map(f=>f.id===item.id?clampFurnitureToFloor({...f,depth:Math.max(.2,Math.min(8,Number(e.target.value)||.2))},roomWidth,roomDepth):f))}/></label>
              <label>高度<input type="number" min=".1" max="3" step=".05" value={item.height} onChange={e=>setFurnitureItems(items=>items.map(f=>f.id===item.id?{...f,height:Math.max(.1,Math.min(3,Number(e.target.value)||.1))}:f))}/></label>
              <label>旋轉角度<input type="number" min="0" max="359" step="5" value={item.rotation} onChange={e=>setFurnitureItems(items=>items.map(f=>f.id===item.id?clampFurnitureToFloor({...f,rotation:((Number(e.target.value)||0)%360+360)%360},roomWidth,roomDepth):f))}/></label>
            </div>
            <label>家具顏色<input type="color" value={item.color} onChange={e=>setFurnitureItems(items=>items.map(f=>f.id===item.id?{...f,color:e.target.value}:f))}/></label>
          </div>)}
          <small>家具上限 60 件；修改會自動儲存至目前瀏覽器，也會隨專案 JSON 匯出。</small>
        </div>
        <div className="section-title">05 / 房間分區</div>
        <div className="room-editor">
          <p>新增房間區域，設定名稱、類型、中心位置與長寬。房間類型會決定情境家具的自動配置；分區與隔間牆仍屬概念示意。</p>
          <button type="button" className="room-add" disabled={rooms.length>=12} onClick={()=>setRooms(current=>{const room={id:crypto.randomUUID(),name:'新房間',type:'other' as RoomType,x:0,z:0,width:Math.min(3,roomWidth),depth:Math.min(3,roomDepth)};setSelectedRoomId(room.id);return [...current,room];})}>＋ 新增房間區域</button>
          {rooms.map((room,index)=><div className="room-card" key={room.id}>
            <div className="room-card-head"><b>房間 {index+1}</b><div><button type="button" onClick={()=>setSelectedRoomId(room.id)}>定位／進入</button><button type="button" onClick={()=>{setRooms(current=>current.filter(r=>r.id!==room.id));if(selectedRoomId===room.id)setSelectedRoomId('');}}>刪除</button></div></div>
            <label>房間名稱<input value={room.name} maxLength={20} onChange={e=>setRooms(current=>current.map(r=>r.id===room.id?{...r,name:e.target.value}:r))}/></label>
            <label>房間類型<select value={room.type??inferRoomType(room.name)} onChange={e=>setRooms(current=>current.map(r=>r.id===room.id?{...r,type:e.target.value as RoomType}:r))}><option value="living">客廳／起居</option><option value="bedroom">臥室</option><option value="dining">餐廳</option><option value="kitchen">廚房</option><option value="bathroom">衛浴</option><option value="study">書房／工作區</option><option value="other">其他空間</option></select></label>
            <label>房門所在邊<select value={room.doorSide??'north'} onChange={e=>setRooms(current=>current.map(r=>r.id===room.id?{...r,doorSide:e.target.value as RoomZone['doorSide']}:r))}><option value="north">北側</option><option value="south">南側</option><option value="east">東側</option><option value="west">西側</option></select></label>
            <label>房門沿牆位置<input type="range" min=".15" max=".85" step=".01" value={room.doorOffset??.5} onChange={e=>setRooms(current=>current.map(r=>r.id===room.id?{...r,doorOffset:Number(e.target.value)}:r))}/><small>{Math.round((room.doorOffset??.5)*100)}%</small></label>
            <div className="room-grid"><label>房間窗戶所在邊<select value={room.windowSide??'none'} onChange={e=>setRooms(current=>current.map(r=>r.id===room.id?{...r,windowSide:e.target.value as RoomZone['windowSide']}:r))}><option value="none">未設定／無窗</option><option value="north">北側</option><option value="south">南側</option><option value="east">東側</option><option value="west">西側</option></select></label><label>窗戶沿牆位置<input type="range" min=".1" max=".9" step=".01" value={room.windowOffset??.5} onChange={e=>setRooms(current=>current.map(r=>r.id===room.id?{...r,windowOffset:Number(e.target.value)}:r))}/><small>{Math.round((room.windowOffset??.5)*100)}%</small></label></div>
            <label>房間窗寬（公尺）<input type="number" min=".5" max="3" step=".05" value={room.windowWidth??1.5} onChange={e=>setRooms(current=>current.map(r=>r.id===room.id?{...r,windowWidth:Math.max(.5,Math.min(3,Number(e.target.value)||.5))}:r))}/></label>
            <div className="room-grid"><label>門軸側<select value={room.doorHinge??'left'} onChange={e=>setRooms(current=>current.map(r=>r.id===room.id?{...r,doorHinge:e.target.value as 'left'|'right'}:r))}><option value="left">左側鉸鏈</option><option value="right">右側鉸鏈</option></select></label><label>開啟角度<input type="range" min="0" max="110" step="5" value={room.doorAngle??70} onChange={e=>setRooms(current=>current.map(r=>r.id===room.id?{...r,doorAngle:Number(e.target.value)}:r))}/><small>{room.doorAngle??70}°</small></label></div>

            <div className="room-grid">
              <label>中心 X（m）<input type="number" step=".1" min={-Math.max(0,roomWidth-room.width)/2} max={Math.max(0,roomWidth-room.width)/2} value={room.x} onChange={e=>setRooms(current=>current.map(r=>r.id===room.id?{...r,x:Math.max(-Math.max(0,roomWidth-r.width)/2,Math.min(Math.max(0,roomWidth-r.width)/2,Number(e.target.value)||0))}:r))}/></label>
              <label>中心 Z（m）<input type="number" step=".1" min={-Math.max(0,roomDepth-room.depth)/2} max={Math.max(0,roomDepth-room.depth)/2} value={room.z} onChange={e=>setRooms(current=>current.map(r=>r.id===room.id?{...r,z:Math.max(-Math.max(0,roomDepth-r.depth)/2,Math.min(Math.max(0,roomDepth-r.depth)/2,Number(e.target.value)||0))}:r))}/></label>
              <label>寬度（m）<input type="number" min=".5" max={roomWidth} step=".1" value={room.width} onChange={e=>setRooms(current=>current.map(r=>{if(r.id!==room.id)return r;const width=Math.min(roomWidth,Math.max(.5,Number(e.target.value)||.5));return {...r,width,x:Math.max(-(roomWidth-width)/2,Math.min((roomWidth-width)/2,r.x))};}))}/></label>
              <label>深度（m）<input type="number" min=".5" max={roomDepth} step=".1" value={room.depth} onChange={e=>setRooms(current=>current.map(r=>{if(r.id!==room.id)return r;const depth=Math.min(roomDepth,Math.max(.5,Number(e.target.value)||.5));return {...r,depth,z:Math.max(-(roomDepth-depth)/2,Math.min((roomDepth-depth)/2,r.z))};}))}/></label>
            </div>
          </div>)}
          <small>點「定位／進入」可聚焦該房間，室內漫遊也會從該區域開始。每個房間可指定一側生成概念房門，門寬約 0.9 公尺；仍屬示意配置。</small>
        </div>
        <div className="section-title">06 / 視覺風格</div>
        <div className="style-options">
          <button className={styleMode==='basic'?'style-card active':'style-card'} onClick={()=>setStyleMode('basic')}><span className="style-preview basic-preview"><i/></span><b>基本 3D</b><small>清晰結構模型</small></button>
          <button className={styleMode==='furnished'?'style-card active':'style-card'} onClick={()=>setStyleMode('furnished')}><span className="style-preview furnished-preview"><i/></span><b>情境家具</b><small>家具配置示意</small></button>
        </div>
        <div className="section-title">07 / 地板與牆面材質</div>
        <div className="style-options surface-options">
          <button className={surfaceMode==='oak'?'style-card active':'style-card'} onClick={()=>setSurfaceMode('oak')}><span className="surface-swatch oak-swatch"/><b>暖木地板</b><small>米色牆面</small></button>
          <button className={surfaceMode==='light'?'style-card active':'style-card'} onClick={()=>setSurfaceMode('light')}><span className="surface-swatch light-swatch"/><b>淺色地板</b><small>純白牆面</small></button>
          <button className={surfaceMode==='stone'?'style-card active':'style-card'} onClick={()=>setSurfaceMode('stone')}><span className="surface-swatch stone-swatch"/><b>石紋灰階</b><small>暖灰牆面</small></button>
        </div>
        <div className="section-title">08 / 日夜光線情境</div>
        <div className="style-options lighting-options">
          <button type="button" className={lightingMode==='day'?'style-card active':'style-card'} onClick={()=>setLightingMode('day')}><span className="lighting-swatch day-swatch">☀</span><b>日間自然光</b><small>明亮清爽</small></button>
          <button type="button" className={lightingMode==='evening'?'style-card active':'style-card'} onClick={()=>setLightingMode('evening')}><span className="lighting-swatch evening-swatch">◒</span><b>黃昏暖光</b><small>溫暖柔和</small></button>
          <button type="button" className={lightingMode==='night'?'style-card active':'style-card'} onClick={()=>setLightingMode('night')}><span className="lighting-swatch night-swatch">☾</span><b>夜間情境</b><small>低照度氛圍</small></button>
        </div>
        <div className="section-title">09 / 空間檢視</div>
        <div className="toggle-row"><span>顯示天花板</span><button className={ceiling?'switch on':'switch'} onClick={()=>setCeiling(v=>!v)} aria-label="切換天花板"><i/></button></div>
        <div className="sidebar-note"><WandSparkles size={16}/><span>目前使用瀏覽器端即時 3D，不需付費 AI API。目前可調整整體寬深比例；門窗與牆體精確尺寸仍需後續校正。</span></div>
      </aside>
      <section className="viewer-column">
        <div className="viewer-toolbar">
          <div className="view-tabs"><button className={view==='dollhouse'?'selected':''} onClick={()=>setView('dollhouse')}><Box size={16}/> 立體模型</button><button className={view==='walk'?'selected':''} onClick={()=>setView('walk')}><Eye size={16}/> 室內漫遊</button></div>
          {view==='dollhouse'&&<div className="camera-presets" aria-label="快速切換觀看角度"><button className={cameraPreset==='perspective'?'active':''} onClick={()=>setCameraPreset('perspective')}>斜角</button><button className={cameraPreset==='front'?'active':''} onClick={()=>setCameraPreset('front')}>正面</button><button className={cameraPreset==='side'?'active':''} onClick={()=>setCameraPreset('side')}>側面</button><button className={cameraPreset==='top'?'active':''} onClick={()=>setCameraPreset('top')}>俯視</button></div>}<button className="icon-btn" title="重設視角" onClick={()=>{setView('dollhouse');setCameraPreset('perspective');}}><RotateCcw size={17}/></button>
        </div>
        <div className="viewer">
          <Scene view={view} cameraPreset={cameraPreset} styleMode={styleMode} surfaceMode={surfaceMode} lightingMode={lightingMode} ceiling={ceiling} planLines={activeLines} wallSegments={analysis?.wallSegments??[]} openingCandidates={analysis?.openingCandidates??[]} rooms={rooms} furnitureItems={furnitureItems} onFurnitureMove={moveFurniture} focusRoom={focusRoom} roomWidth={roomWidth} roomDepth={roomDepth} doorSide={doorSide} doorOffset={doorOffset} doorWidth={doorWidth} windowSide={windowSide} windowOffset={windowOffset} windowWidth={windowWidth} planBounds={planBounds}/>
          <div className="viewer-label"><span className="live-dot"/> 3D 即時預覽 <span className="draft-tag">概念示意</span></div>
          <div className="viewer-hint">{view==='dollhouse'?<><MousePointer2 size={14}/> 拖曳家具可直接移動 · 拖曳空白處旋轉 · 滾輪縮放</>:<>拖曳畫面環視 · W A S D / 方向鍵移動 · 手機可滑動畫面</>}</div>
          {view==='walk'&&<div className="walk-pad" aria-label="手機漫遊方向控制">
            <button onClick={()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'w'}))} aria-label="前進">↑</button>
            <div><button onClick={()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'a'}))} aria-label="左移">←</button><button onClick={()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'s'}))} aria-label="後退">↓</button><button onClick={()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'d'}))} aria-label="右移">→</button></div>
          </div>}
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
