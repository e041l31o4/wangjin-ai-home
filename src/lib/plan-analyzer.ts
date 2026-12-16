export type PlanLine = {
  axis: 'horizontal' | 'vertical';
  position: number;
  start: number;
  end: number;
  strength: number;
};

export type PlanRoomCandidate = { x:number; y:number; width:number; height:number; score:number };

export type PlanAnalysis = {
  width: number;
  height: number;
  lines: PlanLine[];
  roomCandidates: PlanRoomCandidate[];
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
  let sum = 0;
  for (let i = 0; i < gray.length; i++) {
    const p = i * 4;
    gray[i] = Math.round((pixels[p] * 299 + pixels[p + 1] * 587 + pixels[p + 2] * 114) / 1000);
    sum += gray[i];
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
  // Suggest enclosed rectangular zones from pairs of horizontal and vertical wall-like runs.
  // These are reviewable hints only: a floor plan may contain furniture and dimension lines.
  const horizontal=lines.filter(line=>line.axis==='horizontal');
  const vertical=lines.filter(line=>line.axis==='vertical');
  const roomCandidates:PlanRoomCandidate[]=[];
  const covers=(line:PlanLine,a:number,b:number)=>line.start<=a+.045&&line.end>=b-.045;
  for(let hi=0;hi<horizontal.length;hi++)for(let hj=hi+1;hj<horizontal.length;hj++){
    const top=horizontal[hi],bottom=horizontal[hj];
    const y1=Math.min(top.position,bottom.position),y2=Math.max(top.position,bottom.position),h=y2-y1;
    if(h<.12||h>.78)continue;
    for(let vi=0;vi<vertical.length;vi++)for(let vj=vi+1;vj<vertical.length;vj++){
      const left=vertical[vi],right=vertical[vj];
      const x1=Math.min(left.position,right.position),x2=Math.max(left.position,right.position),w=x2-x1;
      if(w<.12||w>.88||w*h<.018)continue;
      if(!covers(top,x1,x2)||!covers(bottom,x1,x2)||!covers(left,y1,y2)||!covers(right,y1,y2))continue;
      const score=(top.strength+bottom.strength+left.strength+right.strength)/4;
      const duplicate=roomCandidates.some(r=>Math.abs(r.x-(x1+x2)/2)<.035&&Math.abs(r.y-(y1+y2)/2)<.035&&Math.abs(r.width-w)<.07&&Math.abs(r.height-h)<.07);
      if(!duplicate)roomCandidates.push({x:(x1+x2)/2,y:(y1+y2)/2,width:w,height:h,score});
    }
  }
  roomCandidates.sort((a,b)=>b.score*a.width*a.height-a.score*b.width*b.height);
  const selectedRooms=roomCandidates.slice(0,12);
  const strong = lines.filter(line => line.strength > 0.12).length;
  const contrast = Math.max(...gray) - Math.min(...gray);
  const confidence: PlanAnalysis['confidence'] = contrast > 110 && strong >= 12 ? 'high' : contrast > 65 && strong >= 5 ? 'medium' : 'low';
  return {
    width, height, lines, roomCandidates:selectedRooms, confidence,
    note: lines.length
      ? '已找出長條深色線段候選，並標出大致起訖位置；文字、家具輪廓及尺寸線仍可能混入，請逐條確認。'
      : '尚未找到明顯長線段。請使用清晰、正向拍攝且對比明顯的平面圖。',
  };
}
