export type PlanLine = {
  axis: 'horizontal' | 'vertical';
  position: number;
  start: number;
  end: number;
  strength: number;
};

export type PlanRoomCandidate = { x:number; y:number; width:number; height:number; score:number; adjacentTo?:number[] };
export type PlanOpeningCandidate = { axis:'horizontal'|'vertical'; position:number; start:number; end:number; gap:number; score:number; side:'north'|'south'|'east'|'west'|null };

export type PlanAnalysis = {
  width: number;
  height: number;
  lines: PlanLine[];
  roomCandidates: PlanRoomCandidate[];
  openingCandidates: PlanOpeningCandidate[];
  confidence: 'low' | 'medium' | 'high';
  note: string;
};

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

/** Browser-only proposal detector. It finds long dark pixel runs; it does not understand CAD semantics. */
export function analyzePlanImage(image: HTMLImageElement): PlanAnalysis {
  const maxSide = 900;
  const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('無法啟動圖片分析畫布');
  ctx.drawImage(image, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height).data;
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i++) {
    const p = i * 4;
    gray[i] = Math.round((pixels[p] * 299 + pixels[p + 1] * 587 + pixels[p + 2] * 114) / 1000);
  }
  // Otsu thresholding adapts to bright scans, gray paper and darker CAD exports.
  // A small histogram pass is cheap at the 900px analysis limit and avoids relying
  // on one fixed fraction of the image's average brightness.
  const histogram = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) histogram[gray[i]]++;
  let weightedTotal = 0;
  for (let i = 0; i < 256; i++) weightedTotal += i * histogram[i];
  let backgroundWeight = 0;
  let backgroundSum = 0;
  let bestVariance = -1;
  let otsuThreshold = 128;
  for (let i = 0; i < 256; i++) {
    backgroundWeight += histogram[i];
    if (!backgroundWeight) continue;
    const foregroundWeight = gray.length - backgroundWeight;
    if (!foregroundWeight) break;
    backgroundSum += i * histogram[i];
    const backgroundMean = backgroundSum / backgroundWeight;
    const foregroundMean = (weightedTotal - backgroundSum) / foregroundWeight;
    const variance = backgroundWeight * foregroundWeight * (backgroundMean - foregroundMean) ** 2;
    if (variance > bestVariance) {
      bestVariance = variance;
      otsuThreshold = i;
    }
  }
  // Clamp extremes so faint gray wall strokes are not discarded on washed-out scans.
  const threshold = clamp(otsuThreshold, 55, 205);
  const proposals: PlanLine[] = [];

  const scan = (axis: PlanLine['axis'], outer: number, inner: number) => {
    const minRun = Math.max(12, Math.round(inner * 0.045));
    const found: { position: number; start: number; end: number; strength: number }[] = [];
    for (let a = 0; a < outer; a++) {
      let runStart = -1;
      let gapStart = -1;
      for (let b = 0; b <= inner; b++) {
        const dark = b < inner && (axis === 'horizontal' ? gray[a * width + b] : gray[b * width + a]) < threshold;
        if (dark) {
          if (runStart < 0) runStart = b;
          gapStart = -1;
        } else if (runStart >= 0 && b < inner) {
          // Bridge tiny anti-aliasing breaks in scanned wall strokes, but not real door gaps.
          if (gapStart < 0) gapStart = b;
          if (b - gapStart <= Math.max(1, Math.round(inner * 0.006))) continue;
          const runEnd = gapStart - 1;
          if (runEnd - runStart + 1 >= minRun) {
            found.push({ position: (a + 0.5) / outer, start: runStart / inner, end: (runEnd + 1) / inner, strength: (runEnd - runStart + 1) / inner });
          }
          runStart = -1;
          gapStart = -1;
        } else if (b === inner && runStart >= 0) {
          const runEnd = b - 1;
          if (runEnd - runStart + 1 >= minRun) {
            found.push({ position: (a + 0.5) / outer, start: runStart / inner, end: (runEnd + 1) / inner, strength: (runEnd - runStart + 1) / inner });
          }
          runStart = -1;
        }
      }
    }
    // Merge neighboring scan rows/columns when their segment extents substantially overlap.
    const groups: typeof found[] = [];
    for (const item of found) {
      const group = groups.find(g => {
        const last = g[g.length - 1];
        const overlap = Math.max(0, Math.min(last.end, item.end) - Math.max(last.start, item.start));
        const shorter = Math.min(last.end - last.start, item.end - item.start);
        return Math.abs(last.position - item.position) <= 3 / outer && shorter > 0 && overlap / shorter > 0.55;
      });
      if (group) group.push(item); else groups.push([item]);
    }
    for (const group of groups) {
      const avg = (key: 'position' | 'start' | 'end' | 'strength') => group.reduce((n, item) => n + item[key], 0) / group.length;
      const line = { axis, position: avg('position'), start: Math.min(...group.map(x => x.start)), end: Math.max(...group.map(x => x.end)), strength: avg('strength') };
      if (line.end - line.start > 0.06) proposals.push(line);
    }
  };

  scan('horizontal', height, width);
  scan('vertical', width, height);
  const lines = proposals.sort((a, b) => b.strength - a.strength).slice(0, 36);
  // A likely opening may appear as two aligned wall segments separated by a gap.
  // This is deliberately conservative and returns reviewable candidates, not confirmed doors/windows.
  const openingCandidates:PlanOpeningCandidate[]=[];
  for(const axis of ['horizontal','vertical'] as const){
    const axisLines=lines.filter(line=>line.axis===axis).sort((a,b)=>a.position-b.position||a.start-b.start);
    for(let i=0;i<axisLines.length;i++)for(let j=i+1;j<axisLines.length;j++){
      const first=axisLines[i],second=axisLines[j];
      if(Math.abs(first.position-second.position)>.012)break;
      const left=first.end<=second.start?first:second;
      const right=first.end<=second.start?second:first;
      const gap=right.start-left.end;
      if(gap<.018||gap>.16)continue;
      const segmentA=left.end-left.start,segmentB=right.end-right.start;
      if(segmentA<.045||segmentB<.045)continue;
      const position=(first.position+second.position)/2;
      const side:PlanOpeningCandidate['side']=axis==='horizontal'?(position<.06?'north':position>.94?'south':null):(position<.06?'west':position>.94?'east':null);
      const score=Math.min(first.strength,second.strength)*(1-Math.abs(first.position-second.position)/.012)*Math.min(1,gap/.035);
      openingCandidates.push({axis,position,start:left.end,end:right.start,gap,score,side});
    }
  }
  openingCandidates.sort((a,b)=>b.score-a.score);
  const selectedOpenings:PlanOpeningCandidate[]=[];
  for(const candidate of openingCandidates){
    const duplicate=selectedOpenings.some(existing=>existing.axis===candidate.axis&&Math.abs(existing.position-candidate.position)<.018&&Math.abs((existing.start+existing.end)/2-(candidate.start+candidate.end)/2)<.08);
    if(!duplicate)selectedOpenings.push(candidate);
    if(selectedOpenings.length>=10)break;
  }
  // Suggest enclosed rectangular zones from pairs of horizontal and vertical wall-like runs.
  // These are reviewable hints only: a floor plan may contain furniture and dimension lines.
  const horizontal=lines.filter(line=>line.axis==='horizontal');
  const vertical=lines.filter(line=>line.axis==='vertical');
  const roomCandidates:PlanRoomCandidate[]=[];
  const coverage=(line:PlanLine,a:number,b:number)=>{
    const span=Math.max(.001,b-a);
    const overlap=Math.max(0,Math.min(line.end,b)-Math.max(line.start,a));
    return Math.min(1,overlap/span);
  };
  const covers=(line:PlanLine,a:number,b:number)=>line.start<=a+.045&&line.end>=b-.045&&coverage(line,a,b)>=.84;
  for(let hi=0;hi<horizontal.length;hi++)for(let hj=hi+1;hj<horizontal.length;hj++){
    const top=horizontal[hi],bottom=horizontal[hj];
    const y1=Math.min(top.position,bottom.position),y2=Math.max(top.position,bottom.position),h=y2-y1;
    if(h<.12||h>.78)continue;
    for(let vi=0;vi<vertical.length;vi++)for(let vj=vi+1;vj<vertical.length;vj++){
      const left=vertical[vi],right=vertical[vj];
      const x1=Math.min(left.position,right.position),x2=Math.max(left.position,right.position),w=x2-x1;
      const aspect=w/h;
      if(w<.12||w>.88||h<.12||w*h<.018||aspect<.38||aspect>2.65)continue;
      if(!covers(top,x1,x2)||!covers(bottom,x1,x2)||!covers(left,y1,y2)||!covers(right,y1,y2))continue;
      // Score both edge strength and how much of each proposed room boundary is actually supported.
      // A short furniture edge should not score like a continuous wall spanning the room.
      const edgeCoverage=(coverage(top,x1,x2)+coverage(bottom,x1,x2)+coverage(left,y1,y2)+coverage(right,y1,y2))/4;
      const edgeStrength=(top.strength+bottom.strength+left.strength+right.strength)/4;
      const cornerSlack=(Math.max(0,x1-top.start)+Math.max(0,x1-bottom.start)+Math.max(0,y1-left.start)+Math.max(0,y1-right.start)
        +Math.max(0,top.end-x2)+Math.max(0,bottom.end-x2)+Math.max(0,left.end-y2)+Math.max(0,right.end-y2))/8;
      const cornerPenalty=1-Math.min(.18,cornerSlack*.45);
      const shapePenalty=aspect<.55||aspect>2.1?.82:1;
      const score=edgeStrength*edgeCoverage*cornerPenalty*shapePenalty;
      const candidate={x:(x1+x2)/2,y:(y1+y2)/2,width:w,height:h,score};
      const intersection=(a:PlanRoomCandidate,b:PlanRoomCandidate)=>{
        const leftEdge=Math.max(a.x-a.width/2,b.x-b.width/2);
        const rightEdge=Math.min(a.x+a.width/2,b.x+b.width/2);
        const topEdge=Math.max(a.y-a.height/2,b.y-b.height/2);
        const bottomEdge=Math.min(a.y+a.height/2,b.y+b.height/2);
        return Math.max(0,rightEdge-leftEdge)*Math.max(0,bottomEdge-topEdge);
      };
      const iou=(a:PlanRoomCandidate,b:PlanRoomCandidate)=>{
        const overlap=intersection(a,b);
        return overlap/(a.width*a.height+b.width*b.height-overlap);
      };
      const duplicate=roomCandidates.some(existing=>{
        const overlap=intersection(existing,candidate);
        const smallerArea=Math.min(existing.width*existing.height,candidate.width*candidate.height);
        // Nested rectangles often come from furniture outlines inside a real room.
        // IoU alone misses containment because the smaller rectangle may have low IoU.
        return iou(existing,candidate)>.68||(smallerArea>0&&overlap/smallerArea>.84);
      });
      if(!duplicate)roomCandidates.push(candidate);
    }
  }
  roomCandidates.sort((a,b)=>(b.score*b.width*b.height)-(a.score*a.width*a.height));
  // Keep the strongest non-overlapping room proposals rather than nested duplicates.
  const selectedRooms:PlanRoomCandidate[]=[];
  for(const candidate of roomCandidates){
    const overlaps=selectedRooms.some(existing=>{
      const leftEdge=Math.max(existing.x-existing.width/2,candidate.x-candidate.width/2);
      const rightEdge=Math.min(existing.x+existing.width/2,candidate.x+candidate.width/2);
      const topEdge=Math.max(existing.y-existing.height/2,candidate.y-candidate.height/2);
      const bottomEdge=Math.min(existing.y+existing.height/2,candidate.y+candidate.height/2);
      const overlap=Math.max(0,rightEdge-leftEdge)*Math.max(0,bottomEdge-topEdge);
      const union=existing.width*existing.height+candidate.width*candidate.height-overlap;
      const smallerArea=Math.min(existing.width*existing.height,candidate.width*candidate.height);
      // Suppress near-identical and strongly-contained proposals while retaining
      // genuinely adjacent rooms whose rectangles only meet at their boundaries.
      return union>0&&(overlap/union>.52||(smallerArea>0&&overlap/smallerArea>.84));
    });
    if(!overlaps)selectedRooms.push(candidate);
    if(selectedRooms.length===12)break;
  }
  // Detect enclosed bright floor regions inside dark wall strokes. This complements
  // line-pair rectangles and is less sensitive to furniture/dimension lines.
  // A tiny 3px closing bridges anti-aliased wall breaks without closing normal doorways.
  const wall=new Uint8Array(width*height);
  for(let i=0;i<wall.length;i++)wall[i]=gray[i]<threshold?1:0;
  const closed=wall.slice();
  // Bridge small breaks in wall strokes, including typical door gaps in scaled
  // residential plans. Keep the bridge bounded so unrelated room areas are not
  // indiscriminately merged.
  const bridgeGap=Math.max(3,Math.min(30,Math.round(Math.min(width,height)*.026)));
  const bridgeRuns=(horizontal:boolean)=>{
    const outer=horizontal?height:width,inner=horizontal?width:height;
    for(let a=0;a<outer;a++){
      let previousEnd=-1;
      for(let b=0;b<inner;b++){
        const index=horizontal?a*width+b:b*width+a;
        if(!wall[index])continue;
        if(previousEnd>=0&&b-previousEnd-1>0&&b-previousEnd-1<=bridgeGap){
          for(let fill=previousEnd+1;fill<b;fill++){
            const target=horizontal?a*width+fill:fill*width+a;
            closed[target]=1;
          }
        }
        previousEnd=b;
      }
    }
  };
  bridgeRuns(true);
  bridgeRuns(false);
  // Thicken one-pixel anti-aliased strokes to make connected wall boundaries
  // survive flood-fill segmentation.
  for(let y=1;y<height-1;y++)for(let x=1;x<width-1;x++){
    const i=y*width+x;
    if(wall[i]||((closed[i-1]&&closed[i+1])||(closed[i-width]&&closed[i+width])))closed[i]=1;
  }
  const visited=new Uint8Array(width*height);
  const queue=new Int32Array(width*height);
  const regionCandidates:PlanRoomCandidate[]=[];
  for(let seed=0;seed<closed.length;seed++){
    if(closed[seed]||visited[seed])continue;
    let head=0,tail=0,minX=width,maxX=0,minY=height,maxY=0,touchesEdge=false;
    visited[seed]=1;queue[tail++]=seed;
    while(head<tail){
      const index=queue[head++],x=index%width,y=Math.floor(index/width);
      if(x<minX)minX=x;if(x>maxX)maxX=x;if(y<minY)minY=y;if(y>maxY)maxY=y;
      if(x===0||y===0||x===width-1||y===height-1)touchesEdge=true;
      const neighbors=[index-1,index+1,index-width,index+width];
      for(const next of neighbors){
        if(next<0||next>=closed.length||visited[next]||closed[next])continue;
        const nx=next%width,ny=Math.floor(next/width);
        if(Math.abs(nx-x)+Math.abs(ny-y)!==1)continue;
        visited[next]=1;queue[tail++]=next;
      }
    }
    const rw=maxX-minX+1,rh=maxY-minY+1,area=tail;
    if(touchesEdge||rw<width*.075||rh<height*.075||area<width*height*.012)continue;
    const aspect=rw/rh,fill=area/(rw*rh);
    if(aspect<.30||aspect>3.2||fill<.28)continue;
    // Require a meaningful proportion of the bounding perimeter to be wall pixels.
    let perimeter=0,dark=0;
    const sample=(x:number,y:number)=>{perimeter++;if(x>=0&&x<width&&y>=0&&y<height&&closed[y*width+x])dark++;};
    for(let x=minX;x<=maxX;x+=Math.max(1,Math.floor(rw/80))){sample(x,minY-1);sample(x,maxY+1);}
    for(let y=minY;y<=maxY;y+=Math.max(1,Math.floor(rh/80))){sample(minX-1,y);sample(maxX+1,y);}
    const enclosure=perimeter?dark/perimeter:0;
    if(enclosure<.22)continue;
    const candidate={x:(minX+maxX+1)/(2*width),y:(minY+maxY+1)/(2*height),width:rw/width,height:rh/height,score:Math.min(.3,.08+enclosure*.18+fill*.04)};
    const duplicate=selectedRooms.some(existing=>{
      const overlap=Math.max(0,Math.min(existing.x+existing.width/2,candidate.x+candidate.width/2)-Math.max(existing.x-existing.width/2,candidate.x-candidate.width/2))
        *Math.max(0,Math.min(existing.y+existing.height/2,candidate.y+candidate.height/2)-Math.max(existing.y-existing.height/2,candidate.y-candidate.height/2));
      return overlap/Math.max(.0001,Math.min(existing.width*existing.height,candidate.width*candidate.height))>.72;
    });
    if(!duplicate)regionCandidates.push(candidate);
  }
  for(const candidate of regionCandidates.sort((a,b)=>b.score*b.width*b.height-a.score*a.width*a.height)){
    const duplicate=selectedRooms.some(existing=>{
      const overlap=Math.max(0,Math.min(existing.x+existing.width/2,candidate.x+candidate.width/2)-Math.max(existing.x-existing.width/2,candidate.x-candidate.width/2))
        *Math.max(0,Math.min(existing.y+existing.height/2,candidate.y+candidate.height/2)-Math.max(existing.y-existing.height/2,candidate.y-candidate.height/2));
      return overlap/Math.max(.0001,Math.min(existing.width*existing.height,candidate.width*candidate.height))>.72;
    });
    if(!duplicate)selectedRooms.push(candidate);
    if(selectedRooms.length>=12)break;
  }
  selectedRooms.sort((a,b)=>b.score*b.width*b.height-a.score*a.width*a.height);
  // Estimate adjacency between accepted room rectangles. This is a geometric hint,
  // not proof of a real doorway or shared structural wall.
  const roomAdjacency=selectedRooms.map(()=>[] as number[]);
  for(let i=0;i<selectedRooms.length;i++)for(let j=i+1;j<selectedRooms.length;j++){
    const a=selectedRooms[i],b=selectedRooms[j];
    const verticalOverlap=Math.max(0,Math.min(a.y+a.height/2,b.y+b.height/2)-Math.max(a.y-a.height/2,b.y-b.height/2));
    const horizontalOverlap=Math.max(0,Math.min(a.x+a.width/2,b.x+b.width/2)-Math.max(a.x-a.width/2,b.x-b.width/2));
    const shareVerticalEdge=(Math.abs(a.x+a.width/2-(b.x-b.width/2))<=.025||Math.abs(b.x+b.width/2-(a.x-a.width/2))<=.025)&&verticalOverlap>.08;
    const shareHorizontalEdge=(Math.abs(a.y+a.height/2-(b.y-b.height/2))<=.025||Math.abs(b.y+b.height/2-(a.y-a.height/2))<=.025)&&horizontalOverlap>.08;
    if(shareVerticalEdge||shareHorizontalEdge){roomAdjacency[i].push(j);roomAdjacency[j].push(i);}
  }
  const roomsWithAdjacency=selectedRooms.map((room,index)=>({...room,adjacentTo:roomAdjacency[index]}));
  const strong = lines.filter(line => line.strength > 0.12).length;
  // Avoid spreading hundreds of thousands of pixels into Math.max/min arguments:
  // that can exceed the browser's argument limit and abort analysis on normal plans.
  let minGray=255,maxGray=0;
  for(let i=0;i<gray.length;i++){
    if(gray[i]<minGray)minGray=gray[i];
    if(gray[i]>maxGray)maxGray=gray[i];
  }
  const contrast = maxGray - minGray;
  const confidence: PlanAnalysis['confidence'] = contrast > 110 && strong >= 12 ? 'high' : contrast > 65 && strong >= 5 ? 'medium' : 'low';
  return {
    width, height, lines, roomCandidates:roomsWithAdjacency, openingCandidates:selectedOpenings, confidence,
    note: roomsWithAdjacency.length
      ? '已結合牆線與封閉區域分析，自動推估房間輪廓；開放式空間、門洞及家具遮擋仍可能影響結果。'
      : '尚未找到可信的封閉房間區域。請使用清晰、正向且包含完整外牆的平面圖。',
  };
}
