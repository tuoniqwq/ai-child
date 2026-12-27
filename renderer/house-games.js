// 本地棋手只看棋盘，不调用对话模型。
const houseGames=(()=>{
  const n=11;
  function score(board,i,side) {
    let score=0;
    for(const [dx,dy] of [[1,0],[0,1],[1,1],[1,-1]]) {
      let count=1,open=0;
      for(const sign of [-1,1]) {
        let x=i%n,y=Math.floor(i/n);
        for(;;) {
          x+=dx*sign;y+=dy*sign;
          if(x<0||x>=n||y<0||y>=n) break;
          if(board[y*n+x]!==side) {if(!board[y*n+x])open++;break;}
          count++;
        }
      }
      if(count>=5) return 1e6;
      score+=open*[0,1,10,110,1300][count];
    }
    return score;
  }
  function reply(board) {
    let best=-1,max=-1;
    board.forEach((v,i)=>{
      if(v) return;
      const value=Math.max(score(board,i,2),score(board,i,1)*.91)+1/(1+Math.abs(i-60));
      if(value>max){best=i;max=value;}
    });
    return best;
  }
  function start(kind,panel,control,data,save,resume,picture,persist) {
    const line=document.createElement('p'),grid=document.createElement('div'),bar=document.createElement('div');
    grid.className='house-game '+kind;bar.className='house-row';line.setAttribute('role','status');
    const size=kind==='chess'?11:kind==='blocks'?8:3;
    grid.style.gridTemplateColumns='repeat('+size+',1fr)';
    panel.append(line,grid,bar);
    const cells=Array.from({length:size*size},(_,i)=>{
      const b=control('',()=>play(i));grid.append(b);return b;
    });
    let board,selected=-1,done=false,color=1,sourceURL;
    function checkpoint() {
      persist({board:board.slice(),selected,color,picture:sourceURL});
    }
    function paint() {
      cells.forEach((b,i)=>{
        const v=board[i];
        b.setAttribute('aria-label',(1+Math.floor(i/size))+' 行 '+(1+i%size)+' 列 '+(kind==='chess'?['空','黑','白'][v]:v));
        if(kind==='chess') b.dataset.piece=v;
        if(kind==='blocks') b.style.background=['#252637','#ef9988','#e6bf7a','#75b59b','#829ad5','#c291b9'][v];
        if(kind==='puzzle') {
          const c=b.firstChild;
          c.getContext('2d').drawImage(source,v%3*80,Math.floor(v/3)*50,80,50,0,0,80,50);
          b.setAttribute('aria-pressed',String(i===selected));
        }
      });
    }
    function play(i) {
      if(done)return;
      if(kind==='chess') {
        if(board[i])return;
        board[i]=1;
        const j=reply(board);
        if(score(board,i,1)===1e6){done=true;line.textContent='黑棋连成五子，你赢了。';}
        else if(j===-1){done=true;line.textContent='平局。';}
        else {board[j]=2;done=score(board,j,2)===1e6;
          line.textContent=done?'白棋连成五子。':'白棋落在 '+(1+Math.floor(j/n))+' 行 '+(1+j%n)+' 列，轮到你。';}
      } else if(kind==='puzzle') {
        if(selected<0)selected=i;
        else {
          [board[i],board[selected]]=[board[selected],board[i]];selected=-1;
          done=board.every((v,k)=>v===k);
          if(done)line.textContent='拼好了，是开局时的小屋。';
        }
      } else board[i]=board[i]===color?0:color;
      paint();checkpoint();
    }
    function reset() {
      board=cells.map((_,i)=>kind==='puzzle'?i:0);done=false;selected=-1;
      if(kind==='puzzle') {
        source.getContext('2d').drawImage(document.getElementById('room-scene'),0,0);
        sourceURL=source.toDataURL('image/png');
        for(let i=8;i>0;i--){const j=Math.floor(Math.random()*i);[board[i],board[j]]=[board[j],board[i]];}
      }
      line.textContent={puzzle:'依次点两块交换，还原开局时的小屋。',blocks:'选颜色搭积木，再点同一块可以拿掉。',chess:'你执黑先行，白棋由本机落子。'}[kind];
    }
    const source=document.createElement('canvas');
    if(kind==='puzzle') {
      source.width=240;source.height=150;
      cells.forEach(b=>{const c=document.createElement('canvas');c.width=80;c.height=50;b.append(c);});
    }
    if(resume && kind==='puzzle')line.textContent='依次点两块交换，还原开局时的小屋。';
    else reset();
    if(resume) {
      board=resume.board.slice();
      if(kind==='puzzle') {
        selected=resume.selected;
        sourceURL=resume.picture;
        source.getContext('2d').drawImage(picture,0,0);
        done=board.every((v,i)=>v===i);
        if(done)line.textContent='已经拼好了。';
      } else if(kind==='chess') {
        const winner=board.find((v,i)=>v && score(board,i,v)===1e6);
        done=!!winner || !board.includes(0);
        line.textContent=done?(winner?['','黑棋','白棋'][winner]+'连成五子。':'平局。'):'接着上一局，轮到你执黑。';
      } else color=resume.color;
    } else if(kind==='puzzle')checkpoint();
    if(kind==='blocks') {
      if(!resume && data.blocks?.length===64)board=data.blocks.slice();
      ['珊瑚','琥珀','青竹','靛蓝','丁香'].forEach((v,i)=>{
        const b=control(v,()=>{color=i+1;for(const child of bar.children)child.setAttribute('aria-pressed',String(child===b));checkpoint();});
        b.setAttribute('aria-pressed',String(i+1===color));bar.append(b);
      });
      bar.append(control('保存',()=>save({op:'blocks',cells:board.slice()})));
    }
    bar.append(control(kind==='blocks'?'清空':'再来一次',()=>{reset();paint();checkpoint();}));
    paint();
  }
  return {start,reply,score};
})();
if(typeof module!=='undefined')module.exports=houseGames;
