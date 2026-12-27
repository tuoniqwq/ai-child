'use strict';

// 每个游戏独立写一份临时进度。落子时不重写相册和整本共读书。
const files={chess:'room-chess.json',blocks:'room-blocks.json',puzzle:'room-puzzle.json'};
function valid(kind,state) {
  if(!state || !Array.isArray(state.board))return false;
  const {board}=state;
  const cells=(n,max)=>board.length===n && Array.from(board).every(v=>Number.isInteger(v) && v>=0 && v<=max);
  if(kind==='chess')return cells(121,2);
  if(kind==='blocks')return cells(64,5) && Number.isInteger(state.color) && state.color>=1 && state.color<=5;
  if(kind!=='puzzle' || !cells(9,8) || new Set(board).size!==9 ||
    !Number.isInteger(state.selected) || state.selected< -1 || state.selected>8 ||
    typeof state.picture!=='string' || state.picture.length>210000 ||
    !/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(state.picture))return false;
  const head=Buffer.from(state.picture.slice(22,54),'base64');
  return head.length===24 && head.toString('hex',0,8)==='89504e470d0a1a0a' &&
    head.readUInt32BE(16)===240 && head.readUInt32BE(20)===150;
}
function change(store,{kind,op,state}={}) {
  if(store.locked)throw Error('正在切换记忆，请稍后再试');
  if(typeof kind!=='string' || !Object.hasOwn(files,kind))throw Error('没有这个小游戏');
  const name=files[kind];
  if(op==='load')return store._load(name,{state:null},v=>v.state===null||valid(kind,v.state)).state;
  if(op==='end')store._save(name,{state:null},true);
  else if(op==='save' && valid(kind,state)) {
    const next={board:state.board};
    if(kind==='blocks')next.color=state.color;
    if(kind==='puzzle')Object.assign(next,{selected:state.selected,picture:state.picture});
    store._save(name,{state:next},true);
  } else throw Error('小游戏进度无效，已保留上一次存档');
  return true;
}
module.exports={change};
