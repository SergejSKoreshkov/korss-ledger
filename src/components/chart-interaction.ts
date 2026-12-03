export function chartPosition(event:{clientX:number;currentTarget:Element}){
  const bounds=event.currentTarget.getBoundingClientRect();
  return Math.max(0,Math.min(1,(event.clientX-bounds.left)/Math.max(1,bounds.width)));
}
