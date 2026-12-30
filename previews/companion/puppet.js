'use strict';
// 原创分层角色。局部坐标以头顶为 y=0，站立时鞋底为 y=680。
// 表情、关节和配件由同一个姿态驱动，缩小时单独绘制眼睛和衣服细节。
const drawChild = (() => {
  const paths = new Map();
  const ink='#552b28', edge='#713327', light='#fff0ba', gold='#ffca52', skin='#ffdbb7';
  const {sin,cos}=Math;
  return function drawChild(c,s) {
    const {time:t,small,lookX:x,lookY:y,blink,delight,pat,talk,scarf,show,wave,walk,step,book,rest,water}=s;
    const sw=small?6.2:2.7;
    c.lineJoin='round';c.lineCap='round';
    function group(a,b,r,fn,k=1,h=1) {
      c.save();c.translate(a,b);c.rotate(r);c.scale(k,h);fn();c.restore();
    }
    function path(d,f,l=ink,w=sw) {
      let p=paths.get(d);
      if(!p){p=new Path2D(d);paths.set(d,p);}
      if(f){c.fillStyle=f;c.fill(p);}
      if(l){c.lineWidth=w;c.strokeStyle=l;c.stroke(p);}
    }
    function line(d,l=ink,w=sw){path(d,null,l,w);}
    function color(x1,y1,x2,y2,...colors){
      const g=c.createLinearGradient(x1,y1,x2,y2);
      colors.forEach((color,i)=>g.addColorStop(i/(colors.length-1),color));return g;
    }
    function oval(a,b,w,h,f,l=null,weight=sw) {
      c.beginPath();c.ellipse(a,b,w,h,0,0,Math.PI*2);c.fillStyle=f;c.fill();
      if(l){c.lineWidth=weight;c.strokeStyle=l;c.stroke();}
    }
    function bird(a,b,scale){
      group(a,b,0,()=>{
        path('M-21 1 Q-48 4 -48 -28 Q-30 -20 -19 -20','#84c7db','#363959',4);
        oval(0,-9,34,31,'#73badd','#363959',4);
        path('M-22 11 Q-7 -13 24 -5 Q38 -3 29 5 Q12 33 -22 11','#ffefd0',null);
        path('M-2 -5 Q-29 -29 -33 -9 Q-23 16 -2 -5','#4788bb','#363959',3);
        oval(17,-20,4,5,ink);oval(16,-22,1.4,1.4,'white');
        path('M30 -18 L46 -10 L31 -6Z','#ffad31',edge,2.5);
        oval(13,-10,5,3,'#f7a191');
      },scale,scale);
    }
    const breath=sin(t*2.3),bob=breath*3-5*walk*Math.abs(sin(step))+13*pat;
    const lean=rest*.21+book*.08+water*.12;
    const lift=rest*61;
    function leg(side){
      const phase=side*walk*sin(step);
      group(side*53,487,phase*.54-side*rest*.62,()=>{
        path('M-33 27L-29 142Q-5 158 28 143L34 27Z',skin);
        path('M-32 83L32 80L30 94Q6 88 -32 100Z','#eda37c',null);
        path('M-31 118Q-10 125 29 117L31 158H-31Z','#fff4de');
        line('M-30 128Q-2 134 29 126','#d89064',4);
        path('M-54 5L-50 75Q-6 86 44 75L49 5Z','#35465a');
        path('M-52 61Q-4 71 47 60L46 82Q-2 92 -54 80Z','#627782');
        group(0,146,phase*-.28,()=>{
          path('M-31 0Q0 -10 29 -2L43 13Q60 16 60 39Q56 52 -33 46Q-42 31 -31 0Z','#c75432');
          path('M10 25Q24 0 50 16Q62 22 60 38L9 39Z','#ffedca');
          path('M-36 28Q-7 36 60 30L60 45Q43 53 -36 46Z','#fff4d3');
          line('M-2 4L23 1M2 13L29 9','#fff1cc',6);
        });
      },side,1-Math.max(0,cos(step)*side)*walk*.15);
    }
    leg(-1);leg(1);
    group(0,bob+lift,0,()=>{
      path('M-97 369Q-187 303 -108 279Q-11 247 89 270Q181 281 116 376Z','#e19230');
      path('M-85 322Q-141 339 -124 406L-134 491Q-143 525 -112 530Q0 548 116 529Q135 514 123 491L116 383Q119 328 78 319Z',color(-100,301,60,535,'#ffe892',gold,'#eda038'));
      path('M-122 378Q-94 437 -126 487L-75 475L-113 505Q3 527 117 498L89 462L128 486L118 365L81 405L35 362L0 388L-82 355Z','#db772329',null);
      path('M-129 502Q2 520 129 500L123 528Q-7 553 -126 527Z','#e8a13d');
      path('M-84 490L-64 454H62L83 489Q2 499 -84 490Z','#f9b33c','#be6b2d',2);
      line('M-67 458L-86 486M66 458L82 483','#ffe189',4);
      path('M-56 282L-42 325L2 357L54 317L43 274Z','#e59068');
      path('M-119 305Q-85 267 -10 330L1 356Q-41 324 -106 352L-131 324Z','#ffdc6c');
      path('M125 290Q58 282 0 355Q58 326 100 343Q160 307 125 290Z','#f8b545');
      line('M-96 321Q-65 309 1 356Q49 318 94 319','#ffed9c',6);
      // 肩带和手缝笑脸徽章
      line('M-96 325Q-56 412 112 491',ink,23);
      line('M-96 325Q-56 412 112 491','#9e5030',17);
      line('M-101 330Q-60 414 107 495','#e9a15b',2);
      group(16,395,0,()=>{
        oval(0,0,40,32,'#c67233',edge);
        oval(0,-3,38,31,'#ffdc71',edge,2);
        if(!small)for(let i=0;i<32;i++)oval(34*cos(i*.19635),-3+27*sin(i*.19635),1.1,1,'#c77730');
        for(const v of [-1,1]){oval(v*14,-7,4,5,ink);oval(v*22,1,6,3.6,'#ff9072');}
        line('M-6 0Q0 8 7 0',ink,2.8);
      });
      if(!small)for(const side of [-1,1])group(side*53,338,breath*.035,()=>{
        line('M0 0Q-3 23 4 50',ink,9);line('M0 0Q-3 23 4 50','#fff0bd',5);
        oval(4,52,6.5,9,'#ffedb7',ink,2);
      });
      group(112,469,.13+sin(t*2)*.032+walk*.14*sin(step),()=>{
        path('M-48 -8Q-4 -23 53 -12Q69 -5 62 55Q52 71 -40 63Q-57 46 -48 -8Z','#854128');
        path('M-48 -10Q-8 -23 51 -14Q63 -4 53 50Q40 63 -39 56Q-56 51 -48 -10Z','#b86738');
        path('M-47 -8Q6 -28 55 -11L50 16Q27 37 -37 23Z','#d38749');
        oval(8,23,10,11,'#ffcc57',edge);
        group(-38,21,.1*sin(t*3)+walk*.35*sin(step),()=>{
          line('M0 0L-6 27',ink,4);bird(-6,42,.63);
        });
      });
      if(scarf){
        path('M-92 326Q-25 324 -31 437L-79 450Q-51 413 -101 353Z','#236787');
        path('M-110 291Q-10 324 104 288L120 325Q98 367 -14 365Q-124 361 -110 291Z','#4096ad');
        path('M-96 301Q-44 355 97 309Q1 375 -105 322Z','#85cccf',null);
        line('M-73 427L-32 418M-76 436L-34 429','#fcdb93',5);
      }
      function arm(side,angle){
        group(side*110,355,angle,()=>{
          path('M-32 -11Q-10 -44 21 -23Q47 -7 49 40Q56 76 39 107L-23 112Q-53 94 -34 51Q-32 15 -32 -11Z',color(-28,8,42,96,'#ffdf78','#ffbd41','#e4872f'));
          path('M-28 82Q15 100 40 67L34 97L-24 104Z','#df7e29',null);
          line('M-35 51L-19 63M28 64L47 48','#ce752c',3);
          path('M-30 95Q11 102 39 86L44 114Q9 139 -26 127Z','#f6af42');
          if(side===-1 && water>.6)return;
          if(side===-1 && wave>.4){
            path('M-22 130Q-49 156 -36 160Q-30 162 -21 154L-23 182Q-20 193 -12 184L-8 162L-7 190Q-1 201 5 190L7 163L13 185Q19 196 25 180L21 159Q32 177 37 170L32 149Q30 136 21 126Z',skin);
            line('M-12 146Q3 157 8 146','#dc886c',2.6);
          }else{
            path('M-16 128Q-26 146 -15 155Q-5 166 6 160Q24 160 28 143L25 124Z',skin);
            line('M-8 147L-10 156M4 149L2 160','#b86145',2.2);
          }
        },side,1);
      }
      arm(1,.36+.38*book+.25*water-.33*walk*sin(step)+breath*.025);
      arm(-1,-.25+.36*walk*sin(step)+wave*(2.52+.18*sin(10*t))+show*2.11+book*.19+water*1.98);
      if(show>.02)group(-231,295+(1-show)*180,.09+.034*breath,()=>{
        path('M-99 -17L96 -17L99 172L-98 174Z','#fff8df');
        line('M-70 134Q-2 122 71 136','#925432',6);
        path('M29 128Q38 103 67 111Q57 128 29 128','#94b44c','#5b7935',2);
        line('M-13 112v14M11 111v15',edge,4);
        bird(3,87,1.36);
        path('M-29 -16Q-26 -39 -10 -33Q7 -42 23 -31Q34 -29 31 -11Q30 -1 19 -5Q13 4 5 -2Q-6 3 -12 -5Q-24 -1 -29 -16Z',skin);
        line('M-12 -5L-15 -18M5 -2L2 -17M19 -5L16 -16','#cb785c',2.5);
      },show,show);
      if(book>.05)group(0,439,-.04,()=>{
        path('M-106 -24Q-39 -38 0 -7Q55 -34 106 -23L90 86Q48 72 0 98Q-41 72 -93 83Z','#3e807d');
        path('M-101 -32Q-43 -43 0 -14Q50 -39 102 -30L101 -18Q47 -22 0 2Q-55 -25 -101 -21Z','#fff2c4');
        line('M0 1V93','#235266',6);
        path('M37 4H57L54 37L45 28L36 36Z','#f58949');
        for(const side of [-1,1])oval(96*side,37,17,25,skin,ink);
      },book,book);
      if(water>.1)group(-181,387,-.12*water,()=>{
        // 握把和手掌跟着壶一起抬起。
        line('M-28 -23Q-12 -91 34 -24','#325369',15);
        path('M40 -14Q112 -24 76 21L30 26M-22 -2L-104 -18L-118 -6L-28 36','#78b8c5');
        path('M-45 -43H47L51 46Q0 64 -48 42Z','#599bb4');
        oval(0,-41,47,10,'#2d6381',ink);
        oval(-26,-52,15,14,skin,ink);
      });
      group(0,302,lean+(x*.065+.044*sin(t*1.45))*(1-pat)-.21*pat+.045*walk*sin(step),()=>{
        c.translate(x*7,-302+y*5+pat*8);head();
      });
    });
    function head(){
      const hair=color(-89,5,62,245,'#ecaa6a','#bb6741','#783631','#55232b');
      const hairLight=color(-45,23,-15,187,'#e8a265','#c8784b','#9b4b36');
      const shadow='#6e3030',silk='#ffd48a';
      path('M-145 258Q-168 267 -181 253Q-155 254 -176 222Q-202 190 -183 156Q-206 157 -208 128Q-189 144 -170 106Q-148 37 -87 29Q-102 12 -93 1Q-85 29 -34 14Q50 -8 105 44Q144 47 169 99Q176 124 196 103Q202 125 180 141Q200 181 180 209Q163 235 189 239Q173 257 145 252Q144 279 118 278L-115 283Q-133 283 -145 258Z',hair);
      for(const side of [-1,1])group(143*side,222,0,()=>{
        oval(0,0,31,34,'#ffc399',ink);
        path('M7 -16C25 -13 18 17 8 17Q-4 17 4 9Q13 5 7 -16','#ec9071',null);
        line('M-1 -12Q18 -27 19 -2','#b15848',2.7);
      },side,1);
      path('M-151 172C-153 77 -69 37 2 39C111 45 155 89 150 194C148 258 122 282 67 301Q-2 332 -68 301C-150 277 -157 235 -151 172Z',color(0,111,0,317,'#f4ac85','#ffdbb7','#ffdfc2','#ffd2ac'));
      path('M-145 200L-118 137Q-86 161 -74 174L-75 138Q-36 182 24 184L8 151Q44 166 101 143L133 187L139 118L2 53L-118 83Z','#ed997255',null);
      group(x*11,4*y+12*book,0,()=>{
        for(const side of [-1,1]){
          const cx=side*91;
          const blush=c.createRadialGradient(cx,247,1,cx,247,43);
          blush.addColorStop(0,'#ff796bb5');blush.addColorStop(1,'#ff887300');
          oval(cx,247,44,31,blush);
          for(let i=-1;i<=1;i++)group(cx+i*10,248,-.12,()=>line('M-3 3L0 -4','#ef866c',2.2));
        }
        for(const side of [-1,1])group(side*68,208,0,()=>{
          group(0,-47-4*delight,0,()=>line('M-21 -3Q4 -15 23 -6','#924238',4));
          const open=1-Math.max(blink,delight,rest);
          if(open<.42) {
            line(rest>.5?'M-29 -3Q0 16 29 -3':'M-28 5Q-1 -24 28 4',ink,small?8:5.6);
          }else group(0,(1-open)*5,0,()=>{
            if(small){
              oval(0,1,23,31,'#401b26');oval(0,16,14,11,'#c46931');
              oval(-side*9,-11,7.5,8,'#fff6d7');return;
            }
            const outline='M-31 7C-33 -35 5 -44 25 -23Q41 -5 27 19C14 38 -21 35 -31 7Z';
            path(outline,'#fff9ee',null);
            c.save();c.clip(paths.get(outline));
            group(x*side*8+sin(t*1.37)*1.4,y*6+6*book,0,()=>{
              oval(0,-1,26,34,color(0,-32,0,32,'#351725','#5b2830','#a44c27','#f7a637'),ink,2.8);
              oval(0,-4,16,24,'#411c25');
              path('M-19 13Q-4 36 20 12Q12 32 -5 28Q-15 26 -19 13','#ffd36c',null);
              oval(-side*10,-16,8.2,9.1,'#fffdf3');
              oval(side*12,-7,3,3,'#ffe7b6');oval(side*9,17,4.8,3.7,'#ffdf90');
              oval(-side*14,12,2,2,'#ffd8aa');
            });c.restore();
            path('M-32 10Q-38 -31 -3 -36Q23 -40 31 -23L40 -27L34 -17Q43 2 29 14Q38 -27 4 -29Q-26 -30 -32 10Z','#46202a','#46202a',2);
            line('M4 31Q16 31 24 24','#a4503d',2.5);
          },1,Math.sqrt(open));
        },side,1);
        if(!small)line('M-2 241Q1 244 4 241','#e59774',2.7);
        group(0,265,0,()=>{
          if(talk>.12 || delight>.35)group(0,0,0,()=>{
            path('M-18 -4Q-1 3 18 -4Q13 24 -2 22Q-15 20 -18 -4Z','#873339');
            path('M-11 12Q2 5 12 11Q1 30 -11 12','#fb987f',null);
          },1,.32+.8*Math.max(talk,delight));
          else line('M-17 -3Q0 10 17 -4',ink,small?5:3.3);
        });
      });
      group(-3*x,-3*y,breath*.006+sin(t*3.4)*.009,()=>{
        path('M-145 227Q-167 182 -179 175Q-197 150 -170 110Q-156 77 -173 68Q-150 67 -143 75Q-125 37 -85 33Q-117 19 -105 5Q-85 30 -44 15Q16 -6 65 20Q114 35 118 7Q130 26 109 43Q150 44 169 101Q173 125 193 118Q188 148 164 143Q171 185 139 227Q146 173 116 125Q104 144 84 150Q92 137 93 117Q45 166 4 156Q12 169 30 173Q-41 185 -78 124Q-77 144 -70 154Q-100 147 -114 129Q-139 159 -145 227Z',hairLight);
        path('M-163 125Q-164 71 -120 63Q-145 104 -122 125Q-115 83 -62 57Q-110 103 -78 137Q-93 128 -99 120L-112 128L-129 152L-147 190L-150 144Z','#8f4434',null);
        path('M-155 103Q-146 54 -89 41Q-124 66 -155 103M-104 81Q-89 51 -57 43L-76 61L-58 55L-84 76L-83 67Z',silk,null);
        path('M26 68Q25 116 92 111Q70 152 9 153Q58 158 95 119L86 150L116 125L135 166Q136 104 100 76Q109 97 99 102Q47 100 26 68','#9d5035',null);
        path('M-68 81Q-58 138 31 171Q-22 174 -49 141Q-74 113 -68 81','#a15339',null);
        line('M-154 137Q-139 140 -130 106M-113 130Q-121 98 -93 79M-77 124Q-81 106 -73 89M-61 70Q-41 143 9 154M-5 49Q35 96 85 88M92 117Q107 102 88 74M116 125Q123 101 108 90M150 135Q159 169 140 191',shadow,2.5);
        path('M-40 40Q11 7 62 39Q96 58 119 42Q101 76 39 50Q4 35 -40 40','#e4a268',null);
        path('M-55 53Q-34 33 -10 30L-13 37L9 34L-3 42L11 43L-30 52L-27 45Z M73 55L92 61L79 66L64 61Z M-147 84L-133 73L-143 93Z','#ffcb81',null);
        line('M-164 91Q-161 122 -190 132M-119 49Q-95 34 -70 33M-63 23Q-10 6 23 16M34 22Q73 44 96 36','#ffe4a2',4);
        group(-30,20,.095*sin(t*2.8)+pat*.62+.14*sin(step)*walk,()=>{
          path('M-2 3C-77 -48 -5 -103 36 -50C-7 -75 -46 -32 4 1Z',hairLight);
          path('M32 -52Q42 -94 93 -70Q75 -69 64 -53Q51 -36 32 -52Z','#a2bd43');
          path('M36 -55Q53 -84 88 -71Q55 -68 36 -55','#ffeb79',null);
          line('M34 -50Q44 -60 65 -62','#607231',2.4);
          line('M-18 -42Q-5 -73 18 -58',light,3.5);
        });
      });
    }
  };
})();
