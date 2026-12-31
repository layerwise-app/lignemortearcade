fn lacquer(p:vec2f,i:i32)->vec3f {return textureSampleBias(pigment,linearWrap,p,i,-.39).rgb;}
fn reliefAt(p:vec2f,i:i32)->vec4f{return textureSampleBias(relief,linearWrap,p,i,-.45);}

// Recover world metres per UV unit. A displaced step uses the perturbed
// tangent frame and the measured depth range appropriate to that surface.
fn heightIntersection(p:vec3f,n:vec3f,uv:vec2f,layer:i32,amount:f32)->vec2f {
  let E=F.eye.xyz-p;
  let d=length(E);
  let grazing=max(abs(dot(E,n)),.145*d);
  let du=dpdx(uv);
  let dv=dpdy(uv);
  let dx=dpdx(p);
  let dy=dpdy(p);
  let a=cross(dy,n);
  let b=cross(n,dx);
  let det=dot(a,dx);
  if(abs(det)<1.e-10||d>8.5||F.optics.x<.01||amount<=0.){return uv;}
  let slope=(du*dot(E,a)+dv*dot(E,b))/(det*grazing);
  let stepSize=F.optics.x*amount*(1.-smoothstep(3.2,8.5,d));
  let width=f32(textureDimensions(relief).x);
  let lod=clamp(.5*log2(width*width*max(dot(du,du),dot(dv,dv)))-.76,0.,5.);
  let steps=select(7.,select(11.,15.,F.lamp.w>.86),d<4.2&&F.lamp.w>.7);
  var h=0.;
  var previous=1.;
  let D=slope*stepSize;
  for(var i=0u;i<=15u;i++){
    let map=textureSampleLevel(relief,linearWrap,uv-D*(h-.43),layer,lod).a;
    let penetration=1.-map-h;
    if(penetration<=0.){
      h+=penetration/(steps*max(.0001,previous-penetration));
      break;
    }
    previous=penetration;h+=1./steps;
  }
  return uv-D*(h-.43);
}
struct Stone {
 @location(0) p:vec3f,
 @location(1) n:vec2f,
 @location(2) uv:vec2f,
 @location(3) color:vec4f,
 @location(4) lm:vec2f,
 @location(5) gi:vec4f
}
struct Surface {
 @builtin(position) clip:vec4f,
 @location(0) p:vec3f,
 @location(1) n:vec3f,
 @location(2) uv:vec2f,
 @location(3) tint:vec3f,
 @location(4) lm:vec2f,
 @location(5) gi:vec4f,
 @location(6) @interpolate(flat) id:u32,
}
// Every station triangle uses either the light atlas or baked vertex light.
// Share one full-precision interpolator. Vertex AO is unorm8, so a negative
// alpha unambiguously marks atlas coordinates. Moving stock keeps Surface
// because it needs both fields for motion and door identity.
struct StaticSurface {
 @builtin(position) clip:vec4f,
 @location(0) p:vec3f,
 @location(1) n:vec3f,
 @location(2) uv:vec2f,
 @location(3) tint:vec3f,
 @location(4) gi:vec4f,
 @location(5) @interpolate(flat) id:u32,
}
@vertex fn world(v:Stone)->StaticSurface {
  let atlas=select(v.gi,vec4f(v.lm,0.,-1.),v.lm.x>0.);
  return StaticSurface(F.vp*vec4f(v.p,1),v.p,unOct(v.n),v.uv,v.color.rgb,atlas,u32(round(v.color.a*255.)));
}
fn fixedSurface(v:StaticSurface)->Surface {
  let uv=select(vec2f(0.),v.gi.xy,v.gi.w<0.);
  return Surface(v.clip,v.p,v.n,v.uv,v.tint,uv,v.gi,v.id);
}
@vertex fn railDepth(@location(0) p:vec3f)->@builtin(position) vec4f {return F.headlamps*vec4f(p,1);}
@vertex fn sunDepth(@location(0) p:vec3f)->@builtin(position) vec4f {return F.sunMatrix*vec4f(p,1);}
@vertex fn torchDepth(@location(0) p:vec3f)->@builtin(position) vec4f {return F.torchMatrix*vec4f(p,1);}
fn sampleC(uv:vec2f,layer:i32)->vec3f {return textureSampleBias(color1k,linearWrap,uv,layer,-.54).rgb;}
fn sampleN(uv:vec2f,layer:i32)->vec3f {return textureSampleBias(norm1k,linearWrap,uv,layer,-.54).rgb;}
// Wake slopes affect the reflection vector only on wet floor samples.
// The signed age distinguishes a compact impact from a boot print.
fn wakeSlope(p:vec3f)->vec2f{
  var slope=vec2f(0.);
  // Both sources of chop are shared by every wave on this fragment.
  let flow=p.xz*vec2f(1.71,1.63)-vec2f(.079,-.067)*F.eye.w;
  let grain=sampleN(flow,2).xy-.5;
  let chop=(noise(flow*5.61)-.5)+grain.x*.51;
  for(var i=0u;i<8u;i++){
    let w=F.wakes[i];
    if(w.w==0.){break;}
    if(abs(p.y-w.z)>.154){continue;}
    let v=p.xz-w.xy;
    let d2=dot(v,v);
    if(d2>2.66){continue;}
    let r=sqrt(d2+.0001);
    let age=abs(w.w);
    let gun=w.w<0.;
    let frequency=select(54.,84.,gun);
    let radius=age*(1.381-.234*age)+select(.089,.021,gun);
    let delta=r-radius+chop*min(.041,r*.179);
    let back=select(11.,16.,gun);
    let envelope=exp(-max(-delta*back,delta*34.))*(1.-smoothstep(.0,1.3,age));
    let spread=cos(delta*frequency+.27+grain.y*2.);
    let wave=spread*envelope*select(.066,.084,gun)*sat(.697+1.23*chop);
    slope+=(v/r+grain*.82)*wave;
  }
  return slope;
}
fn ripple(p:vec2f,t:f32)->vec2f {
  let ij=floor(p);
  let s=hash(ij);
  let center=.61*(vec2f(hash(ij+33.),hash(ij-41.))-.5);
  let d=fract(p)-.5-center;
  let age=fract(s+t*.63);
  let r=length(d);
  let w=r-age*.39;
  return d/max(r,.001)*sin(w*121.)*exp(-abs(w)*28.)*sat(1.-age)*smoothstep(.0,.13,age);
}
@fragment fn matter(v:StaticSurface)->GBuffer {
  return shadeStone(fixedSurface(v),false);
}
// Quarter-turn copies face players approaching either platform or crossing.
// Cut the 2 from one stencil, including the notch in its top left corner.
fn doublePoints(d:vec2f,r:f32)->f32 {
  var p=select(sign(d.y)*d,sign(d.x)*vec2f(-d.y,d.x),abs(d.x)>abs(d.y));
  p.y-=r-.798;
  if(abs(p.x)>.54||abs(p.y)>.34){return 0.;}
  p.x+=p.y*.127;
  let a=abs(p-vec2f(-.233,.023));
  let x=max(abs(a.x-a.y)-.059,max(a.x,a.y)-.157);
  let b=p-vec2f(.174,0.);
  let top=abs(abs(b.y)-.222)-.057;
  let upper=max(max(abs(b.y+.126)-.119,.075-b.x),b.x-.179);
  let bar=max((abs(b.y+1.04*b.x)-.073)*.73,abs(b.y)-.179);
  let notch=max(abs(b.y+.166)-.057,abs(b.x+.124)-.054);
  let two=max(abs(b.x)-.179,min(min(upper,bar),min(notch,top)));
  return 1.-smoothstep(-.006,.016,min(x,two));
}

fn shadeStone(v:Surface,mobile:bool)->GBuffer {
  let m=materials[v.id];
  let style=i32(m.channels.y);
  let layer=i32(m.channels.x);
  let p=v.p-vec3f(0,0,select(0.,v.lm.y,mobile));
  let uv=v.uv;
  let patchUV=vec2f(p.x+p.z*.391,p.z-p.x*.176)+p.y*vec2f(.172,.73);
  let n=normalize(v.n);
  var c=vec3f(1);
  var nr=vec3f(.5,.5,.65);
  var coat=1.;
  let channel=i32(m.channels.w)-1;
  let du=dpdx(uv)*.745;
  let dv=dpdy(uv)*.745;
  var reliefHeight=.47;
  if(channel>=0&&style==16){
    let finish=textureSampleGrad(relief,linearWrap,uv,channel,du,dv);
    c=textureSampleGrad(pigment,linearWrap,uv,channel,du,dv).rgb;
    nr=finish.rgb;
    coat=finish.w;
  }else if(channel>=0){
    var depth=.0024;
    if(style==5||style==4){depth=.0163;}
    if(style==1){depth=.0091;}
    if(style==14){depth=.0271;}
    if(style==3||style==7||style==15){depth=.0;}
    let at=heightIntersection(v.p,n,uv,channel,depth);
    let bump=textureSampleGrad(relief,linearWrap,at,channel,du,dv);
    c=textureSampleGrad(pigment,linearWrap,at,channel,du,dv).rgb;
    nr=bump.rgb;
    reliefHeight=bump.w;
  }
  else if(m.channels.z>1500.){c=textureSampleBias(prints,linearWrap,uv,layer,-.54).rgb;}
  else if(m.channels.z>700.){
    c=sampleC(uv,layer);
    let finish=textureSampleBias(norm1k,linearWrap,uv,layer,-.54);
    nr=finish.rgb;
    coat=finish.w;
  }
  else if(layer>=0){
    c=textureSampleBias(color512,linearWrap,uv,layer,-.54).rgb;
    let finish=textureSampleBias(norm512,linearWrap,uv,layer,-.54);
    nr=finish.rgb;
    coat=finish.w;
  }
  if(channel<0&&m.channels.z>700.&&style!=16){nr.y=1.-nr.y;}
  let tint=pow(max(v.tint,vec3f(0)),vec3f(2.2));
  var base=c*tint*m.base.rgb;
  var metal=m.state.y;
  var rough=clamp(m.state.x+(nr.b-.63)*.64,.075,.99);
  var detail=(nr.xy*2.-1.)*m.state.z;
  let erosion=m.state.w*F.optics.y;
  var emit=m.base.w*circuit(m.circuit.x);
  var wet=0.;
  // The secondary grime field is tied to the building, not to the repeating
  // local UVs. Stains continue over the train ribs, panels and window rubbers.
  let plane=select(vec2f(p.x+p.z,-p.y),p.xz,abs(n.y)>.68);
  let crust=lacquer(plane*.292+vec2f(.13,.41),2);
  let micro=lacquer(plane*1.217+vec2f(.817,.036),1);
  let stains=sat((.36-crust.r)*2.12+(.13-micro.r)*1.6);
  let occlude=1.-erosion*(stains*.57+smoothstep(.48,.97,noise(patchUV*.82))*.3);
  base*=max(.15,occlude);
  if(style==1||style==14){
    let s=noise(p.xz*.473-.752);
    let rain=1.-smoothstep(.418,.507,s*.63+.217*noise(p.zx*1.071)+.081*noise(p.xz*4.721)+.08*crust.r+.052*nr.b+.093*reliefHeight);
    wet=rain*smoothstep(.86,.99,n.y);
    if(style==14 && layer<0 && channel<0){wet=1.;}
    rough=mix(min(.89,rough*.78),.063+.087*micro.r,wet);
    metal=mix(metal,.06,wet);
    detail*=mix(.91,.028,wet);
    let time=F.eye.w;
    let drips=ripple(p.xz*1.32,time)+.87*ripple(p.zx*1.971,time*1.125);
    let wave=sampleN(p.xz*.156+vec2f(time*.0029,0),2).xy-.5;
    detail+=wet*(drips*.052+wave*.086);
    if(wet>.013&&F.wakes[0].w!=0.){
      // A broken crest spreads the torch reflection over a larger area.
      let slope=wakeSlope(p);
      let crest=wet*smoothstep(.004,.049,length(slope));
      rough+=crest*(.126+.161*micro.r);
      detail+=wet*slope;
    }
    base*=mix(vec3f(.681,.704,.727),vec3f(.218,.24,.254),wet);
    if(style==1 && n.y>.55) {
      let powder=lacquer(p.xz*.552,9);
      let sand=reliefAt(p.xz*.552,9);
      let silt=noise(p.xz*2.761+3.45)*.353+noise(p.xz*.716)*.449+.38*sand.w;
      let flake=smoothstep(.71,.81,silt)*.96*(1.-wet*.76);
      base=mix(base,powder*vec3f(.41,.372,.315),flake);
      detail=mix(detail,(sand.xy-.5)*2.,flake);
      rough=mix(rough,.88,flake);
      let seep=1.-smoothstep(.065,.334,reliefHeight);
      base*=1.-seep*.32;
      // Scuff trails cross the joints, then disappear under standing water.
      let skid=lacquer(vec2f(p.x*1.381,p.z*.196)+p.z*.063,2).r;
      base*=1.-smoothstep(.056,.297,skid)*.28*(1.-wet);
      let debris=smoothstep(.634,.82,noise(p.xz*.934)+.171*stains-.23*powder.r);
      base=mix(base,powder*.44,debris*(1.-wet));
      rough+=debris*.16*(1.-wet);
    }
  }else if(style==2||style==4){
    let broken=reliefAt(plane*.419,7);
    let mass=noise(plane*.551+3.1)+.248*noise(plane*2.7)+.113*noise(plane*9.671)+.184*(broken.a-.48);
    let damage=smoothstep(.912,1.015,mass+stains*.173)*sat(F.optics.y);
    let ruined=lacquer(plane*.417,11);
    base=mix(base,ruined*vec3f(.76,.67,.614),damage);
    let streak=sampleC(plane*vec2f(.726,.159),0);
    base*=1.-sat((.31-streak.r)*2.36)*vec3f(.58,.65,.71);
    let dirt=1.-smoothstep(.06,.68,p.y+.244*noise(plane*4.374));
    base*=1.-dirt*.75;
    rough=mix(select(.66,.213,style==2)+nr.b*.12,.91,max(damage,dirt));
    detail=mix(detail,(reliefAt(plane*.417,11).xy*2.-1.)*.93,damage);
    let leakCoord=plane*vec2f(.69,.138)+vec2f(.39,1.37);
    let vertical=lacquer(leakCoord,3);
    let runoff=sat((.227-vertical.r)*4.37)*smoothstep(.31,.687,noise(plane*.37)+.19*stains);
    base*=1.-runoff*vec3f(.54,.65,.79);
    rough=mix(rough,.156,runoff*(1.-damage));
    let scab=smoothstep(.481,.794,broken.a)*stains*damage;
    detail+=(broken.xy-.5)*scab*.64;
    base*=1.-.33*scab;
  }else if(style==3||style==8||style==7){
    let chip=lacquer(plane*.653,3);
    let erosionMap=noise(plane*.787)+.239*stains+.063*noise(plane*26.);
    let scar=1.-smoothstep(.055,.122,chip.g+.126*(1.-erosionMap));
    let weather=sat(erosion*(smoothstep(.805,1.195,erosionMap)+scar*.76));
    base=mix(base,chip*vec3f(.48,.263,.166),weather);
    metal=mix(metal,.19,weather);
    rough=mix(rough*.823,.79,weather);
    let flake=reliefAt(plane*.653,3);
    detail+=weather*(flake.xy-.5)*1.764;
    let topcoat=lacquer(plane*vec2f(.644,.371),6);
    let creep=smoothstep(.074,.247,(.36-topcoat.r)*erosion);
    base*=1.-creep*vec3f(.37,.49,.59);
    let soot=sat((.363-crust.g)*3.1)*sat(erosion)*(1.-smoothstep(.072,.341,micro.r));
    base*=1.-soot*.637;
    detail+=soot*(reliefAt(plane*.53,6).xy-.5)*.443;
    rough=clamp(rough+.12*creep-.087*soot,.112,.977);
  }else if(style==5){
    base*=.591+.711*micro.r;
    rough=.783;
    base*=.629+.549*reliefHeight;
  }else if(style==6){
    rough=.087+.227*stains;
    detail=(sampleN(plane,0).xy-.5)*.117;
  }else if(style==10) {
    detail+=(sampleN(plane*.921,0).xy-.5)*.465;
    base*=1.14-.465*stains;
    rough=max(rough,.59);
    emit*=.406;
    let board=lacquer(plane*.531+vec2f(.65,.39),6);
    let rust=lacquer(plane*vec2f(.624,.173),3);
    let scratch=smoothstep(.813,.996,noise(plane*3.01)*.51+.621*(1.-board.g)+.37*(.35-micro.g));
    let fade=sat(erosion*2.3);
    base=mix(base,rust*vec3f(.66,.421,.292),scratch*fade);
    emit*=1.-scratch*.922;
    base*=mix(vec3f(1.),vec3f(.67,.678,.696)+.631*board,fade);
  }else if(style==11||style==17){
    if(style==17){emit*=flicker(F.eye.w);}
    base=m.base.rgb*tint;
  }else if(style==16){
    rough=clamp(nr.b,.133,.97);
    // The paint, rubber and exposed metal sections share a single scan.
    // Its normal map carries the inverted, range-limited metallic signal.
    metal*=sat((1.-coat)*(255./192.));
    if(m.circuit.y>.5){
      // A scuffed safety band. The two paint colours are carried by the
      // underlying scan, so losing a flake reveals the original aggregate.
      let stone=c*m.base.rgb*vec3f(.708,.687,.624)*max(.15,occlude);
      let shell=reliefAt(uv*vec2f(5.71,3.98)+.143*p.xz,3);
      let grit=reliefAt(uv*vec2f(9.71,6.53)+.075*p.xz,2);
      let band=sat((.78-v.tint.b)*3.1);
      let tape=abs(p.y-select(0.,-1.04,p.y<-.01)-.6974);
      let edge=smoothstep(.048,.072,tape);
      let thin=dot(detail,detail)*1.14+.069*stains+.131*edge;
      let worn=smoothstep(.838,.969,(1.-shell.a)*.68+.46*grit.w+thin);
      let peel=band*F.optics.y*worn;
      base=mix(base,stone*(.61+.82*grit.b),peel);
      rough=mix(rough,.51+.34*grit.w,band*(1.-peel));
      detail+=(grit.xy-.5)*.49+(shell.xy-.5)*.62*peel;
      let salt=1.-smoothstep(.046,.28,p.y-select(0.,-1.04,p.y<-.01)+.073*grit.w+.149*micro.g);
      base*=1.-vec3f(.38,.34,.31)*salt*F.optics.y;

      // Stain origins sit at the two feet of each lifting eye. The face
      // of this scan tapers slightly, hence the drift in U down the wall.
      let along=uv.y+.076*uv.x-.607;
      let trunk=uv.x-.079*along+.007*(shell.x-.5)+.005*(micro.r-.18);
      let left=abs(trunk-.34);
      let right=abs(trunk-.753);
      let seep=vec2f(abs(left-.0147),abs(right-.011));
      let core=vec2f(1.)-smoothstep(vec2f(.001),vec2f(.005,.004),seep);
      let run=vec2f(1.)-smoothstep(vec2f(.012,.008),vec2f(.117,.204)+vec2f(.076,.046)*grit.w,vec2f(along));
      let spread=vec2f(1.)-smoothstep(vec2f(.01),vec2f(.042,.027),vec2f(left,right));
      let wash=sat(dot(.86*core+.453*spread,run)*(.311+.49*shell.w+.77*grit.w));
      let rust=wash*smoothstep(-.012,.003,along)*F.optics.y;
      base*=mix(vec3f(1),vec3f(.467,.208,.087),rust);
      rough=mix(rough,.714,rust);
    }else if(m.circuit.w>.5){
      let grit=reliefAt(uv*vec2f(4.35,6.83),2);
      let scuff=F.optics.y*(.47+.432*stains+.175*grit.b);
      rough=mix(rough,max(rough,.468+.107*grit.b),scuff);
      detail+=(grit.xy-.5)*.352*scuff;
    }
  }
  if(!mobile&&emit>0.&&F.switchboard.x>0.){
    for(var i=0u;i<u32(F.switchboard.x);i++){
      let f=F.failures[i];
      let d=lampOffset(f,p);
      if(dot(d,d)>square(f.center.w+.009)){continue;}
      if(f.point.w==SUPPLY_LAMP){
        // The strip keeps its tinted cover; the label is only backlit.
        if(style==11){base*=mix(.24,1.,f.point.x);}
        emit*=f.point.x;
        break;
      }
      if(f.point.w<=-1.){
        // Phosphor decays along the whole glass envelope. The overheated
        // cathode flicks once more at the end of the tube.
        let age=max(0.,F.time.x+f.point.w+1.);
        let electrode=exp(-19.*length(p-f.point.xyz));
        let sputter=exp(-square((age-.073)*102.));
        base*=vec3f(.21,.245,.26)*(1.-.77*electrode);
        rough=.32;
        emit=emit*exp(-age*26.)*.31+electrode*(14.*exp(-age*43.)+7.*sputter);
        break;
      }
      // Carbon at the strike, crazing in the diffuser and a brief violet arc.
      let hit=p-f.point.xyz;
      let radius=length(hit);
      let burn=exp(-radius*9.5);
      let dp=select(hit.xy,hit.zy,abs(n.x)>abs(n.z));
      let q=select(dp,hit.xz,abs(n.y)>.707);
      let angle=atan2(q.y+.00001,q.x);
      let grit=noise(723.*q);
      let spokes=sin(14.*angle+2.6*sin(angle*5.)+.72*noise(q*114.));
      let fracture=burn*(1.-smoothstep(.028,.189,abs(spokes)));
      let powder=.62*grit+.38*noise(81.*q);
      base=base*(.058+.159*powder)*(1.-burn)+vec3f(.021+.27*fracture);
      metal=.35+.33*fracture;
      rough=.211+powder*.391;
      let age=max(0.,F.time.x-f.point.w);
      emit=.054*exp(-age*3.1)+burn*27.*exp(-age*58.);
      base+=vec3f(.34,.58,.82)*exp(-age*19.);
      break;
    }
  }
  var projected=vec3f(0.);
  if(!mobile&&F.transit.x>0.){
    for(var i=0u;i<u32(F.transit.x);i++){
      let area=F.hazards[i];
      let v0=p-area.center.xyz;
      let r2=dot(v0.xz,v0.xz);
      let ext=area.center.w;
      if(r2>square(ext+.81)||abs(v0.y)>1.58){continue;}
      let elapsed=area.pressure.y;
      let radial=sqrt(r2+.0001);
      let pools=.53*noise(p.xz*3.36)+.24*noise(p.xz*1.93)+.18*noise(p.xz*19.12)+.18*crust.r;
      if(area.pressure.x==0.){
        let level=.045+.057*(1.-exp(-.139*elapsed));
        let height=pools*.036+level-v0.y;
        let cover=smoothstep(.0,.067,height)*(1.-smoothstep(ext-.34,ext+.08,radial+.541*(pools-.47)));
        if(cover<.001||v0.y<-.059){continue;}
        let w=cover*smoothstep(.81,.988,n.y);
        let wave=sampleN(p.zx*vec2f(.141,.239)+elapsed*vec2f(.054,-.017),2).xy-.5;
        let foam=exp(-2.54*radial)*area.pressure.z;
        let pulses=sin(39.*radial-elapsed*18.)*.086*exp(-radial*.932);
        let drips=ripple(p.zx*1.36,elapsed*1.674);
        let crest=vec2f(.083*smoothstep(1.73,2.56,radial),.042)+.18*foam;
        var running=wave*crest+drips*.083+v0.xz/radial*pulses;
        if(w>.013&&F.wakes[0].w!=0.){running+=wakeSlope(p);}
        base=mix(base,base*.217+vec3f(.007,.015,.016)+foam*.082*pools,cover);
        metal=mix(metal,.079,w);
        detail=mix(detail,running,w);
        rough=mix(rough,.064+.049*foam,w);
        if(area.pressure.w>.01){
          let buzz=max(.0,sin(57.*F.time.x+v0.x*.6));
          projected+=area.pressure.w*w*vec3f(.086,.327,.831)*buzz*(pools+.6);
        }
      }else if(area.pressure.x==1.){
        let edge=radial-.93*ext+.54*(pools-.41);
        let scar=(1.-smoothstep(-.159,.349,edge))*sat(1.-v0.y*.39)*smoothstep(.02,1.72,elapsed);
        let ash=scar*(.43+.48*smoothstep(.08,.76,stains+.182));
        let hot=area.pressure.z;
        base*=1.-ash;
        rough=mix(rough,.86,ash);
        metal=mix(metal,.067,ash);
        let coals=smoothstep(.67,.913,pools+.148*noise(p.xz*64.));
        projected+=hot*vec3f(2.53,.193,.014)*coals*scar;
      }
    }
  }
  // Small dashes mark the exact score boundary and disappear clockwise as
  // the timer expires. Low rubble and puddles catch the same projection.
  if(F.hotspot.w!=0.&&n.y>.19&&abs(v.p.y-F.hotspot.y)<.341){
    let d=v.p.xz-F.hotspot.xz;
    let r=abs(F.hotspot.w);
    if(dot(d,d)<square(r+.296)){
      let dist=length(d);
      let dd=abs(dist-r);
      let u=.5+atan2(d.x+.0001,-d.y)/(2.*PI);
      let stepNo=fract(72.*u);
      let line=1.-smoothstep(.018,.046,dd);
      let edge=exp(-dd*14.1);
      let dash=(1.-smoothstep(.071,.089,abs(dist-r+.202)))*(1.-smoothstep(.066,.164,abs(stepNo-.5)));
      let gap=1.-smoothstep(.016,.046,abs(dist-r+.316));
      let arc=select(.047,1.,u<F.paths.z);
      let pulse=square(.5+.5*sin(F.time.x*5.3));
      let ink=select(vec3f(1.69,.503,.029),vec3f(.08,1.184,.748),F.hotspot.w<0.);
      projected+=ink*(.82+.179*pulse)*(line+.071*edge+dash*.74+gap*arc+.81*doublePoints(d,r)+.009)*
        sat(n.y)*(.51+.51*micro.g);
    }
  }
  var normal=mappedNormal(n,p,uv,detail);
  rough=filteredRoughness(rough,normal);
  // Train dirt uses coach space. Orient the normal toward the world eye.
  if(dot(n,F.eye.xyz-v.p)<0.){normal=-normal;}
  if(mobile){
    let ao=select(.89,.67,v.gi.x==2.);
    return GBuffer(vec4f(min(base,vec3f(1.)),clamp(rough,.056,.99)),packCoach(normal,metal,v.gi),packLight(base*emit+projected,ao,false));
  }
  var irradiance=v.gi;
  if(v.lm.x>0.){
    let l=textureSampleLevel(bake,linearClamp,v.lm,0);
    irradiance=vec4f(l.rgb,sat((l.w*255.-32.)/222.));
  }
  let gi=irradiance.rgb*irradiance.rgb;
  let ao=irradiance.w;
  let light=gi*gi*8.*F.sky.w;
  return GBuffer(vec4f(min(base,vec3f(1)),clamp(rough,.048,.99)),packSurface(normal,metal,false),packLight(light+emit+projected/max(.071,lum(base)),ao,false));
}
@fragment fn markings(v:StaticSurface)->@location(0) vec4f {return signage(fixedSurface(v));}
fn signage(v:Surface)->vec4f {
  let m=materials[v.id];
  let raw=sampleC(v.uv,i32(m.channels.x));
  let c=pow(max(raw,vec3f(0)),vec3f(.4545));
  let ink=1.-min(c.r,min(c.g,c.b));
  let grime=m.channels.y>12.5;
  let a=smoothstep(.042,.33,ink)*select(.957,.85,grime);
  let fade=sampleC(vec2f(v.p.x+v.p.z,v.p.y+v.p.z*.13)*.558,2).r;
  let color=select(raw*.66,raw*.39,grime);
  return vec4f(color*pow(v.tint,vec3f(2.2)),a*sat(.704+fade*2.6));
}
