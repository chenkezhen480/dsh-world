// Original illustrated kitten. Draw each anatomical part on its own transparent sheet.
export function moonKitten(palette=0,trim){
  const layers=[]
  let g
  const [dark,sea,foam,shadow,ink]=[
    ['#115675','#26b5bc','#a2f5e5','#a5cfdc','#223854'],
    ['#5f418b','#ae73c3','#ffe1f4','#d1bde7','#412f58'],
    ['#a74043','#ef7860','#ffe0b1','#e0bbb2','#572d3b']
  ][palette]
  const white='#fffcf0',gold='#ffd362',salmon='#fc9391'
  function layer(name,role,x,y,draw,when='all'){
    const img=document.createElement('canvas');img.width=img.height=640
    g=img.getContext('2d');g.lineCap=g.lineJoin='round'
    draw()
    layers.push({name,role,img:trim(img),x:0,y:0,scale:1,angle:0,px:x,py:y,when,alpha:1})
  }
  function grad(y,h,...colors){
    const f=g.createLinearGradient(0,y,0,h);colors.forEach((c,i)=>f.addColorStop(i/(colors.length-1),c));return f
  }
  function p(d,c,line=ink,w=6){
    const a=new Path2D(d)
    if(c){g.fillStyle=c;g.fill(a)}
    if(line){g.strokeStyle=line;g.lineWidth=w;g.stroke(a)}
  }
  function o(x,y,a,b,c,line=null,w=5,rot=0){
    g.beginPath();g.ellipse(x,y,a,b,rot,0,Math.PI*2)
    g.fillStyle=c;g.fill()
    if(line){g.strokeStyle=line;g.lineWidth=w;g.stroke()}
  }
  function star(x,y,r,c=white){
    g.save();g.translate(x,y);g.scale(r/16,r/16)
    p('M0 -18 Q2 -2 15 0 Q2 2 0 18 Q-2 2 -15 0 Q-2 -2 0 -18',c,null)
    g.restore()
  }
  function side(s,draw){g.save();if(s>0){g.translate(640,0);g.scale(-1,1)}draw();g.restore()}
  const pair=cb=>[-1,1].forEach(s=>cb(s,s<0?'左':'右'))
  layer('海浪尾巴','tail',415,501,()=>{
    p('M396 488 Q476 515 490 444 C500 381 570 366 594 406 Q551 407 551 442 Q586 421 605 460 Q563 452 548 497 Q518 578 391 550Z',grad(411,558,foam,sea,dark))
    p('M454 542 Q511 534 524 484 Q529 460 544 448',null,foam,6)
    star(514,459,12);o(535,415,5,5,white)
  })
  layer('远侧飘带','tail',222,385,()=>{
    p('M237 378 Q132 442 63 369 Q75 419 106 432 L64 450 Q158 488 240 417Z',grad(370,465,foam,sea,dark))
    p('M91 415 Q145 437 192 414',null,white,4);star(131,445,10,gold)
  })
  layer('身体','body',320,554,()=>{
    p('M200 400 Q229 354 314 368 Q420 347 440 417 Q488 564 351 561 Q275 574 214 540 Q171 509 200 400Z',grad(399,560,shadow,white,'#f8e8ca'))
    o(252,552,61,30,white,ink,6,-.12);o(388,552,61,30,white,ink,6,.12)
    p('M239 576 L239 562 M258 579 L258 566 M382 578 L382 565 M400 575 L400 563',null,shadow,5)
    o(320,507,40,26,'#ffedc9')
    p('M292 497 Q320 512 348 497 Q344 532 318 532 Q296 531 292 497',sea,ink,4)
    p('M302 503 Q319 519 338 503',null,foam,3)
  })
  pair((s,n)=>layer(n+'爪',s<0?'pawL':'pawR',320+s*91,424,()=>side(s,()=>{
    p('M213 409 Q177 419 168 465 Q161 499 194 506 Q236 516 252 447 Q251 416 213 409Z',grad(412,504,shadow,white))
    p('M178 488 L183 478 M191 497 L197 485',null,shadow,4)
  })))
  layer('水手披肩','body',320,433,()=>{
    p('M209 375 Q157 434 188 448 L246 435 L292 470 L319 449 L349 470 L400 435 L456 447 Q477 430 435 377Z',grad(384,465,sea,dark))
    p('M197 432 L250 420 L292 453 L317 433 L350 453 L395 420 L445 431',null,foam,5)
  })
  layer('星铃','pendant',320,423,()=>{
    o(320,449,24,24,grad(425,475,'#fff8ad',gold,'#e78935'),ink)
    p('M301 450 Q320 456 339 450 M320 456 L320 468',null,ink,4)
    star(314,440,7)
  })
  pair((s,n)=>layer(n+'耳',s<0?'earL':'earR',320+s*135,216,()=>side(s,()=>{
    p('M140 249 Q91 178 131 79 Q145 55 209 106 L254 161Z',grad(87,221,sea,foam,white),ink,7)
    p('M148 204 Q126 166 145 107 Q171 119 206 157Z',grad(111,204,salmon,'#ffcab7'),ink,4)
    p('M148 206 Q142 168 162 153 L165 175 L184 151 L201 192Z',white,null)
    p('M139 91 Q151 89 169 102',null,white,5)
  })))
  layer('脸','head',320,383,()=>{
    const head='M117 276 Q115 190 191 144 Q242 110 320 112 Q445 107 504 200 Q529 238 524 284 L539 314 L525 312 Q538 361 488 388 C421 431 210 434 152 387 Q104 352 116 312 L100 317Z'
    p(head,grad(141,417,'#defffa',white,'#fff7e5','#eddbc6'),ink,7)
    pair(s=>side(s,()=>{
      p('M123 280 Q134 273 160 288 Q135 287 121 303 M124 316 Q144 303 155 316 Q132 318 123 330',sea,null)
      o(186,341,36,18,'#ffb3aa98')
      for(let k=0;k<3;k++)p('M'+(168+k*13)+' 347 l5 -11',null,'#f3847f',4)
      p('M146 340 L94 332 M148 353 L101 367',null,ink,4)
    }))
    p('M308 322 Q320 317 332 322 L321 331 Q318 332 308 322',ink,null)
  })
  pair((s,n)=>{
    const x=320+s*95
    layer(n+'眼白','eye',x,292,()=>{
      o(x,292,41,48,'#fbfffb',ink,6)
    })
    layer(n+'瞳孔','iris',x,292,()=>{
      o(x,292,34,42,grad(254,336,ink,dark,sea,foam))
      o(x,282,20,28,ink)
      o(x-12,273,10,12,white)
      star(x+14,299,9);o(x-3,320,5,4,'#dcfff2')
    })
    layer(n+'睫毛','lid',x,292,()=>side(s,()=>{
      p('M179 282 Q187 238 224 241 Q254 241 264 268 Q235 237 205 259 Q190 268 179 282',ink,ink,3)
      p('M191 262 Q176 262 171 247 Q181 252 197 252Z',ink,null)
    }))
    layer(n+'眉','brow',x,222,()=>side(s,()=>p('M200 226 Q219 213 237 221',null,dark,6)))
  })
  layer('微笑','mouth',320,338,()=>p('M291 338 Q304 358 320 335 Q338 358 349 338',null,ink,6),'neutral')
  layer('说话','mouth',320,339,()=>{
    p('M294 337 Q321 345 346 337 Q343 377 320 376 Q297 374 294 337Z','#8b3b4f',ink,5)
    p('M303 359 Q319 351 337 360 Q320 386 303 359',salmon,null)
  },'joy')
  layer('惊喜脸红','face',320,362,()=>pair(s=>o(320+s*132,345,42,20,'#ff8a8570')),'poke')
  pair((s,n)=>layer(n+'发梢','hair',320+s*148,175,()=>side(s,()=>{
    p('M161 174 Q115 190 119 249 Q120 283 147 284 Q145 263 160 249 Q190 223 184 188',grad(181,283,dark,sea,foam),ink,5)
    p('M132 237 L139 219',null,foam,5)
  })))
  layer('海风刘海','hair',318,134,()=>{
    p('M145 201 C178 132 242 103 321 112 Q438 108 490 190 Q448 176 416 184 Q435 198 435 216 Q372 210 351 173 Q332 216 266 227 Q287 208 280 188 Q218 217 145 201Z',grad(116,223,dark,sea,foam),ink,6)
    p('M172 190 Q222 197 252 173 M299 205 Q325 192 330 171 M384 178 Q402 202 422 204',null,'#e2fff9ae',6)
    star(236,173,9);star(259,165,5)
  })
  layer('月亮贝雷帽','head',337,155,()=>{
    p('M244 138 Q229 83 304 54 Q402 19 465 81 Q493 119 444 153 L347 130Z',grad(44,147,sea,dark,ink))
    p('M241 130 Q338 87 454 136 L444 164 Q340 125 251 157Z',grad(116,164,foam,sea),ink,5)
    p('M267 111 Q278 77 330 67',null,'#ffffffab',7)
    o(345,43,16,9,gold,ink,4)
    p('M395 64 C362 98 405 132 431 102 C423 146 357 129 361 92 Q366 65 395 64Z',gold,ink,4)
    star(408,87,13,'#fff4a7');star(444,95,6)
  })
  return layers
}
