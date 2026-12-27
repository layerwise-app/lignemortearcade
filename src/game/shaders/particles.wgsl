// The same stream draws displaced glass, motes, smoke, and combustion.
// Geometric axes are in metres, so the flight of each fleck has parallax.
struct Particle {
  p:vec4f, dx:vec4f, dy:vec4f, tint:vec4f,
}
struct Vertex {
  @builtin(position) clip:vec4f,
  @location(0) uv:vec2f,
  @location(1) tint:vec4f,
  @location(2) state:vec4f,
  @location(3) viewZ:f32,
  @location(4) @interpolate(flat) source:vec4f
}
@group(1) @binding(0) var<storage,read> sprites:array<Particle>;
@group(1) @binding(1) var depthTex:texture_depth_2d;
@group(1) @binding(4) var litAir:texture_3d<f32>;
// Difference two line integrals across the particle. Dividing by the loss
// of transmittance recovers local incident radiance, including the moving
// silhouettes and projected shafts that lit the intervening dust.
fn inSmoke(uv:vec2f,depth:f32,neutral:vec3f)->vec3f{
  if(F.tuning.x<=0.||depth<=.06){return neutral;}
  let dir=normalize(position(uv,.01)-F.eye.xyz);
  let metre=depth/max(.1,dot(dir,F.front.xyz));
  let size=f32(textureDimensions(litAir).z);
  let at=(size-1.)*sqrt(sat(metre/62.));
  let lo=textureSampleLevel(litAir,linearClamp,vec3f(uv,(max(0.,at-.71)+.5)/size),0.);
  let hi=textureSampleLevel(litAir,linearClamp,vec3f(uv,(min(size-1.,at+.71)+.5)/size),0.);
  let weight=max(0.,lo.w-hi.w);
  let radiance=max(hi.rgb-lo.rgb,vec3f(0.))/(weight+.0017);
  let soft=radiance/(1.+radiance*.458);
  let response=neutral*(.617+1.84*soft)+soft*.106;
  let lit=mix(neutral,response,smoothstep(.0008,.006,weight));
  return lit*lo.w+lo.rgb;
}
// Headlight glare is an optical effect. A sign, an attacker or the gun can
// hide part of a lamp. Sample the aperture once per vertex so the glow fades
// as a unit and doesn't get sliced up by the chrome trim behind the bulb.
fn aperture(p:vec3f)->f32{
  var sum=0.;
  for(var j=-1;j<=1;j++){
    for(var i=-1;i<=1;i++){
      let mid=F.vp*vec4f(p+vec3f(f32(i)*.082,f32(j)*.082,0.),1.);
      if(mid.w<.04){continue;}
      let uv=toUV(mid);
      let inset=min(uv,1.-uv);
      let edge=min(inset.x,inset.y);
      if(edge<=0.){continue;}
      let z=readZ(depthTex,vec2i(uv*F.size.xy));
      let depth=viewDistance(z);
      sum+=smoothstep(-.012,.012,depth-mid.w)*smoothstep(0.,.045,edge);
    }
  }
  return sum/9.;
}
@vertex fn particle(@builtin(vertex_index) i:u32,@builtin(instance_index) index:u32)->Vertex {
  let s=sprites[index];
  let uv=array<vec2f,6>(vec2f(-1,-1),vec2f(1,-1),vec2f(1,1),vec2f(-1,-1),vec2f(1,1),vec2f(-1,1))[i];
  let p=s.p.xyz+s.dx.xyz*uv.x+s.dy.xyz*uv.y;
  var clip=F.vp*vec4f(p,1.);
  if(s.p.w==11.){
    // Project a conservative rectangle. The intersection and occlusion
    // are both evaluated against the volume in world space.
    let mid=F.vp*vec4f(s.p.xyz,1.);
    let r=s.dx.w*.862;
    let sx=length(vec3f(F.vp[0].x,F.vp[1].x,F.vp[2].x));
    let sy=length(vec3f(F.vp[0].y,F.vp[1].y,F.vp[2].y));
    let at=mid.xy/max(.01,mid.w);
    let extent=(vec2f(sx,sy)+abs(at))*r/max(.01,mid.w-r);
    var screen=clamp(at+uv*extent,vec2f(-1),vec2f(1));
    if(mid.w< -r){screen=vec2f(2);}
    clip=vec4f(screen,.5,1.);
  }
  let soft=min(length(s.dx.xyz)*.68,.46);
  var tint=s.tint;
  var source=vec4f(s.p.xyz,s.dx.w);
  if(s.p.w==8.){
    // Retain the struck plane in camera-relative metres. The depth test
    // alone lets a round hole extend past the edge of a narrow prop.
    let axis=normalize(cross(s.dx.xyz,s.dy.xyz));
    source=vec4f(axis,dot(axis,s.p.xyz-F.eye.xyz));
  }
  if(s.p.w==13.||s.p.w==14.){tint.w*=aperture(s.p.xyz);}
  if(s.p.w==15.){
    // Express the reflected strip of overhead light in the rotating
    // droplet frame. Estimate the two nearby sources once per vertex.
    let key=F.camera[1].xyz-F.camera[0].xyz*.55;
    let glint=vec2f(dot(key,normalize(s.dx.xyz)),dot(key,normalize(s.dy.xyz)));
    let strobe=F.flash.xyz-s.p.xyz;
    let cone=F.torchMatrix*vec4f(s.p.xyz,1.);
    let beam=F.sun.w*(1.-smoothstep(.1,.68,length(cone.xy)/max(.01,cone.w)));
    let shine=beam*10./(9.+clip.w*clip.w)+F.flash.w*.55/(.38+dot(strobe,strobe));
    let trail=length(s.dy.xyz)/length(s.dx.xyz);
    source=vec4f(glint,shine,trail);
    tint.w*=smoothstep(.104,.536,clip.w);
  }
  return Vertex(clip,uv,tint,vec4f(s.p.w,s.dx.w,s.dy.w,soft),clip.w,source);
}
fn fbm(p:vec2f)->f32{
  let T=mat2x2f(1.33,1.71,-1.71,1.33);
  let u=T*p+.317;
  let v=T*u+7.631;
  return noise(p)*.471+noise(u)*.284+noise(v)*.151+noise(T*v)*.094;
}
@fragment fn particulate(v:Vertex)->@location(0) vec4f{
  let kind=i32(round(v.state.x));
  let z=readZ(depthTex,vec2i(v.clip.xy));
  let uv=v.uv;
  let seed=v.state.z;
  let life=v.state.y;
  let albedo=v.tint.rgb;
  let r2=dot(uv,uv);
  let r=sqrt(r2);
  // A thin flash just in front of the brake. The sight and hand still
  // occlude it. Smoke uses a soft intersection with eye-linear depth.
  if(z>1.){discard;}
  if(kind==11){
    let scenePoint=position(v.clip.xy*F.size.zw,z);
    return fireRay(v.source,scenePoint,v.clip.xy,seed,v.tint.w);
  }
  let depth=viewDistance(z);
  let dz=depth-v.viewZ;
  if(kind!=13&&kind!=14&&dz<-.002){discard;}
  let strength=v.tint.w;
  var alpha=0.;
  var lit=vec3f(0);
  if(kind==0||kind==7||kind==9){
    // Billowing pressure cloud, red aerosol or vapour.
    if(r2>1.){discard;}
    let q=uv*2.7+vec2f(seed,seed*.631);
    let st=q+vec2f(.72,-.57)*life;
    let curl=vec2f(noise(st),noise(st+917.))-.5;
    let shape=fbm(st*1.683+curl*(1.9+life));
    let edge=1.-smoothstep(.15,.98,r+curl.y*.217);
    let puff=smoothstep(.262,.77,shape);
    let feather=smoothstep(0.,max(.004,v.state.w),dz);
    alpha=strength*edge*puff*feather;
    lit=albedo*(.51+shape)*alpha;
    if(kind!=7&&alpha>.001&&F.vapor.z>0.){
      lit=inSmoke(v.clip.xy*F.size.zw,v.viewZ,albedo*(.51+shape))*alpha;
    }
    if(kind==7){
      let strand=smoothstep(.288,.75,fbm(q*vec2f(2.84,4.67)+curl*4.+life));
      alpha=sat(alpha*1.38*strand*mix(.247,1.,smoothstep(.69,2.52,v.viewZ)));
      lit=albedo*alpha*(1.25-shape);
    }
    if(kind==9){
      // A burst parts the existing cloud along the line of fire. Its
      // edges still catch the light as they roll past the barrel.
      let radial=length((v.clip.xy-.5*F.size.xy)*F.size.w);
      let clear=1.-smoothstep(.033,.196,radial);
      let scatter=1.-clear*.81;
      alpha*=1.-.62*clear;
      lit=lit*(1.-.62*clear)+vec3f(1.,.317,.076)*scatter*F.flash.w*1.78*alpha;
    }
  }else if(kind==1){
    // Finite streak. An additive core inside a warm outer halo.
    // Incandescent flecks burn brightest at the leading end. A thin
    // afterglow follows the exposure, tapering out along the trail.
    let travel=uv.y*.5+.5;
    let f=smoothstep(.012,.83,travel)*(1.-smoothstep(.81,1.,travel))*strength;
    let width=.32+.68*travel;
    let center=exp(-square(uv.x/width)*26.);
    lit=(albedo*(.14*sat(1.-abs(uv.x/width))+center)+vec3f(.71,.55,.31)*square(center))*f;
  }else if(kind==2){
    let facet=dot(uv,vec2f(.76,.42));
    if(r> .803+noise(uv*1.31+seed)*.198 || facet<-.53){discard;}
    alpha=sat(strength);
    let spec=select(.13,.96,facet<.13)+select(0.,.416,uv.y>.33);
    lit=albedo*alpha*spec;
  }else if(kind==17){
    // Torn fibres taper towards one end. The freshly exposed face is lighter.
    let tooth=noise(vec2f(uv.x*2.,uv.y*8.)+seed);
    let chip=uv.x+.14*uv.y;
    if(abs(chip)>.846+.146*tooth||abs(uv.y)>.608-.296*uv.x+.19*tooth){discard;}
    alpha=sat(strength);
    let edge=smoothstep(.16,.27,uv.y+uv.x*.219+tooth*.116);
    lit=albedo*alpha*(.18+.36*tooth+.73*edge);
  }else if(kind==15){
    // The leading bulb is thick and dark. A stretched tail passes
    // more light, catching a thin reflection along the meniscus.
    let trail=(v.source.w-1.)*.317;
    let jitter=sin(seed*2.73+life*6.);
    let x=uv.x+.108*(1.-uv.y)*jitter*trail;
    let p=vec2f(x/(.796+(.044*jitter+.407*uv.y)*trail),uv.y-.116*trail);
    let r2drop=dot(p,p);
    let blur=.088+.21*(1.-smoothstep(.35,1.5,v.viewZ))+.072*trail;
    if(r2drop>1.+blur){discard;}
    let depthMix=smoothstep(-.002,.009,dz);
    let thickness=sqrt(sat(1.-r2drop));
    let absorb=.44+.555*thickness;
    let spec=p-v.source.xy*.407;
    let band=exp(-dot(spec,spec)*101.)*.073;
    let edge=square(1.-thickness)*.032;
    let torch=exp(-r2drop*51.)*.073;
    let gloss=(band+edge)*(.363+.387*v.source.z)+torch*v.source.z;
    let body=albedo*(.823-.562*thickness)*(.67+.485*v.source.z);
    alpha=strength*depthMix*absorb*(1.-smoothstep(.82-blur,1.+blur,r2drop));
    lit=alpha*(body+gloss*vec3f(1.,.753,.614));
  }else if(kind==3){
    lit=albedo*square(sat(1.-r2))*strength;
  }else if(kind==4){
    // Hot core of a fire and the cooler recirculating eddies around it.
    let y=uv.y*.5+.5;
    let drift=vec2f(seed+uv.x*1.58,y*2.73-life*2.38);
    let bend=fbm(drift*vec2f(.65,.73))-.5;
    let x=uv.x+(y+.13)*bend*1.29;
    let turb=fbm(drift*vec2f(2.47,1.12)+vec2f(bend*1.42,y));
    let field=(.91-y)*1.1-abs(x)+(.38+bend)*.112+(turb-.5)*1.17;
    let flame=smoothstep(.027,.222,field)*(1.-smoothstep(.65,1.,abs(uv.x)))*smoothstep(0.,.231,y);
    let k=clamp(field,0.,1.);
    let blackbody=vec3f(.93+.71*k,.071+.643*k*k,.004+.168*k*k*k);
    alpha=flame*.63;
    lit=blackbody*flame*(.45+5.681*k)*strength;
  }else if(kind==5){
    // Rapid expanding combustion at the barrel. Radial supersonic jets
    // are broken up by the crossflow and change with every discharge.
    let theta=atan2(uv.y,uv.x);
    let a=sin(theta*4.+seed);
    let jet=pow(abs(a),19.)*.24+pow(sat(sin(3.*theta+.7*seed)),24.)*.37;
    let n=fbm(uv*6.+seed+life*3.1);
    let front=.24+.37*n+jet;
    let falloff=1.-smoothstep(0.,front,r);
    let core=exp(-r2*69.);
    // The sight looks past the bore. Reduce the upper jets through the
    // aperture while keeping the lower jets and the reflected flash.
    let aimOffset=(v.clip.xy-.5*F.size.xy)*F.size.w;
    let hood=1.-mix(.40,.924,F.effects.w)*(1.-smoothstep(.024,.088,length(aimOffset)));
    lit=(albedo*(falloff*falloff*(.33+n*2.28)+.159*exp(-r2*4.9))+vec3f(2.,1.61,.91)*core)*strength*sat((1.-r)*4.)*hood;
  }else if(kind==6||kind==14||kind==16){
    let outer=exp(-4.11*r2)*sat(2.7-2.7*r);
    let halo=outer*.22+.09*exp(-abs(r-.43)*37.)*outer;
    lit=albedo*strength*(halo+exp(-r2*23.)*.52+exp(-r2*183.)*1.93);
    // Only the muzzle halo sits behind the sight hood. Keep headlights,
    // fire and distant strikes at their scene brightness.
    if(kind==16){
      let radial=length((v.clip.xy-.5*F.size.xy)*F.size.w);
      lit*=1.-mix(.38,.84,F.effects.w)*(1.-smoothstep(.028,.118,radial));
    }
  }else if(kind==8){
    // Clip the mark to the local surface, including holes in broken glass.
    let fragment=position(v.clip.xy*F.size.zw,z)-F.eye.xyz;
    let gap=abs(dot(v.source.xyz,fragment)-v.source.w);
    if(gap>.006){discard;}
    // Vehicle spall and cracked glaze. Material-dependent dent colour.
    let pit=r+.154*noise(uv*4.+seed)+.085*noise(uv*15.+seed);
    let cavity=1.-smoothstep(.246,.364,pit);
    let glaze=(1.-smoothstep(.46,.79,pit))*(.21+noise(uv*6.+seed));
    let radial=vec2f(atan2(uv.x,uv.y)*11.,r*3.38);
    let rind=(1.-smoothstep(.0,.13,abs(noise(radial+seed)-.5)))*sat(.65-r*.79);
    let rim=select(.22,1.,uv.y<0.);
    alpha=sat(cavity+glaze+.78*rind)*strength*(1.-smoothstep(.002,.006,gap));
    lit=albedo*alpha*(.06*glaze+glaze*(1.-cavity)*rim);
  }else if(kind==12){
    // The water core is a chain of camera-facing segments following the
    // ballistic arc. Advect microdroplets along the same path.
    let phase=life+uv.y*select(.034375,.02291667,seed<.5);
    let u=vec2f(uv.x*2.71,phase*37.5-F.time.x*50.)+seed;
    let droplet=fbm(u);
    let thread=sin(13.2*uv.x+noise(u*1.956)*14.);
    let spill=1.-smoothstep(.22,.92,abs(uv.x)+.67*(droplet-.51));
    alpha=strength*spill*(.11+.55*droplet)*smoothstep(.02+.31*life,.54,droplet+.076);
    let flash=pow(sat(thread),9.)*(.515+1.42*droplet);
    lit=alpha*albedo*(.103+.477*droplet+flash*1.51);
  }else if(kind==10||kind==13){
    let stripe=exp(-uv.y*uv.y*123.)*exp(-abs(uv.x)*3.76);
    lit=albedo*strength*stripe*(1.-abs(uv.x));
  }
  return vec4f(lit,sat(alpha));
}
