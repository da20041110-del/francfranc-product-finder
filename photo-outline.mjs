const runtime='https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22-rc.20250304';
const model='https://storage.googleapis.com/mediapipe-models/interactive_segmenter/magic_touch/float32/1/magic_touch.tflite';
let service;
export function getSegmenter(){
  if(!service)service=(async()=>{
    const {FilesetResolver,InteractiveSegmenter}=await import(runtime+'/vision_bundle.mjs');
    const wasm=await FilesetResolver.forVisionTasks(runtime+'/wasm');
    return InteractiveSegmenter.createFromOptions(wasm,{
      baseOptions:{modelAssetPath:model,delegate:'CPU'},outputCategoryMask:true,outputConfidenceMasks:false
    });
  })().catch(e=>{service=null;throw e;});
  return service;
}
// Retain only the connected foreground touched by the user.
export function readTapMask(data,width,height,x,y){
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||
    width*height>1024*1024||data.length!==width*height||
    !Number.isFinite(x)||!Number.isFinite(y)||x<0||x>1||y<0||y>1)return null;
  const tx=Math.min(width-1,Math.floor(x*width)),ty=Math.min(height-1,Math.floor(y*height));
  const start=ty*width+tx;
  if(data[start]!==1)return null;
  const keep=new Uint8Array(data.length), queue=new Int32Array(data.length);
  let head=0,tail=0,left=tx,right=tx,top=ty,bottom=ty;
  function push(i){if(!keep[i]&&data[i]===1){keep[i]=1;queue[tail++]=i;}}
  push(start);
  while(head<tail){
    const i=queue[head++], xx=i%width, yy=(i/width)|0;
    left=Math.min(left,xx);right=Math.max(right,xx);top=Math.min(top,yy);bottom=Math.max(bottom,yy);
    if(xx>0)push(i-1);if(xx+1<width)push(i+1);
    if(yy>0)push(i-width);if(yy+1<height)push(i+width);
  }
  const coverage=tail/data.length;
  if(coverage<.004||coverage>.90)return null;
  return {keep,width,height,left,top,right:right+1,bottom:bottom+1,coverage};
}
function canvas(w,h){
  const c=document.createElement('canvas');c.width=w;c.height=h;return c;
}
export function cutOut(source,x,y,segmenter){
  // Cap input resolution for both memory and latency; never send user pixels over a network.
  const scale=Math.min(1,672/Math.max(source.naturalWidth,source.naturalHeight));
  const w=Math.max(1,Math.round(source.naturalWidth*scale)),h=Math.max(1,Math.round(source.naturalHeight*scale));
  const pixels=canvas(w,h);
  const px=pixels.getContext('2d');
  px.drawImage(source,0,0,w,h);
  let selection=null;
  segmenter.segment(pixels,{keypoint:{x,y}},result=>{
    const m=result.categoryMask;
    // The pinned Magic Touch model represents the selected object as category 0;
    // 255 is the unclassified/background category. Normalize before geometry.
    if(m&&m.width*m.height<=1024*1024){
      const binary=Uint8Array.from(m.getAsUint8Array(),value=>value===0?1:0);
      selection=readTapMask(binary,m.width,m.height,x,y);
    }
  });
  if(!selection)return null;
  const {keep,width,height,left,top,right,bottom}=selection;
  const alpha=canvas(width,height),a=alpha.getContext('2d');
  const shapes=a.createImageData(width,height),rim=a.createImageData(width,height);
  for(let i=0;i<keep.length;i++){
    if(!keep[i])continue;
    shapes.data[i*4+3]=255;
    const col=i%width;
    const edge=col===0||col===width-1||i<width||i>=keep.length-width
      ||!keep[i-1]||!keep[i+1]||!keep[i-width]||!keep[i+width];
    if(edge){rim.data[i*4]=255;rim.data[i*4+1]=245;rim.data[i*4+2]=210;rim.data[i*4+3]=255;}
  }
  a.putImageData(shapes,0,0);
  const contour=canvas(width,height);
  contour.getContext('2d').putImageData(rim,0,0);
  const overlay=canvas(w,h),o=overlay.getContext('2d');
  o.fillStyle='rgba(22,16,13,.42)';o.fillRect(0,0,w,h);
  o.globalCompositeOperation='destination-out';o.drawImage(alpha,0,0,w,h);
  const edge=canvas(w,h),eb=edge.getContext('2d');
  eb.shadowColor='#f8dfa5';eb.shadowBlur=8;eb.drawImage(contour,0,0,w,h);
  eb.shadowBlur=0;eb.drawImage(contour,0,0,w,h);
  // Composite the selected subject over neutral white for the catalog image model.
  px.globalCompositeOperation='destination-in';px.drawImage(alpha,0,0,w,h);
  const l=Math.floor(left*w/width),t=Math.floor(top*h/height);
  const cw=Math.max(1,Math.ceil(right*w/width)-l),ch=Math.max(1,Math.ceil(bottom*h/height)-t);
  const side=Math.ceil(Math.max(cw,ch)*1.16);
  const cropped=canvas(side,side),cc=cropped.getContext('2d');
  cc.fillStyle='#f8f8f8';cc.fillRect(0,0,side,side);
  cc.drawImage(pixels,l,t,cw,ch,Math.floor((side-cw)/2),Math.floor((side-ch)/2),cw,ch);
  return {overlay,edge,cropped,coverage:selection.coverage};
}
