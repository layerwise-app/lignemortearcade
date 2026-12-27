// Reconstruct one physical reflected ray per coarse tile. The full-rate
// resolve keeps the sharper on-screen hit when one can be trusted.
struct LampRay { pos:vec4f, energy:vec4f, axis:vec4f, circuit:vec4f }
@group(3) @binding(0) var camDepth:texture_depth_2d;
@group(3) @binding(1) var camPaint:texture_2d<f32>;
@group(3) @binding(2) var camSurf:texture_2d<u32>;
@group(3) @binding(3) var sunDepth:texture_depth_2d;
@group(3) @binding(4) var lampDepth:texture_2d_array<f32>;
@group(3) @binding(5) var<storage,read> lamps:array<LampRay>;
@group(3) @binding(6) var<storage,read> lightIDs:array<u32>;
@group(3) @binding(7) var mirrorField:texture_storage_2d<rgba16float,write>;

@group(3) @binding(9) var signalShadowMap:texture_2d_array<f32>;
@group(3) @binding(10) var toolDepth:texture_depth_2d;
@group(3) @binding(11) var expressDepth:texture_depth_2d;
@group(3) @binding(12) var reflectedFlames:texture_storage_2d<rgba16float,write>;

// Integrate the unresolved hot core against a cone whose cross-section
// grows with roughness, depth and the reflected tile's solid angle. The
// finite endpoint is the closest opaque hit on the actual reflected ray.
fn emitter(o:vec3f,d:vec3f,end:f32,cone:f32,site:vec3f,width:f32)->f32{
  let offset=site-o;
  let t=dot(d,offset);
  if(t<=0.||t>end+width){return 0.;}
  let projected=offset-t*d;
  let radius2=square(width)+square(cone*t);
  let miss=dot(projected,projected)/radius2;
  if(miss>6.25){return 0.;}
  let edge=smoothstep(-width,width,end-t);
  return exp(-1.32*miss)*edge*square(width)/radius2;
}

fn volumeImage(o:vec3f,d:vec3f,end:f32,rough:f32,tile:f32)->vec3f{
  let cone=tile+rough*rough*.54;
  var sum=vec3f(0.);
  for(var i=0u;i<6u;i++){
    let b=F.hearths[i];
    let size=b.base.w;
    if(size<.01){continue;}
    let v=b.base.xyz-o;
    let t=dot(v,d);
    let tangent=v-d*t;
    if(t< -size||t>end+size||dot(tangent,tangent)>square(size*1.17+2.6*cone*t)){continue;}
    let lean=vec3f(.097,1.,b.flame.y*.57-.044);
    let time=F.eye.w*.969+b.base.z;
    // The tongues share draft and phase with fireRay. The upper, cooler
    // envelope loses more intensity as a wider cone integrates its shape.
    let swish=sin(time*2.7+b.base.x)*.084;
    let a=b.base.xyz+size*.197*lean;
    let b1=b.base.xyz+size*(vec3f(swish,0.,0.)+.47*lean);
    let c=emitter(o,d,end,cone,a,size*.243);
    let tip=emitter(o,d,end,cone,b1,size*.145);
    let pair=emitter(o,d,end,cone,a+size*vec3f(.236,.052,.075),size*.109)
            +emitter(o,d,end,cone,a-size*vec3f(.254,.041,.087),size*.108);
    sum+=b.flame.x*(vec3f(3.77,1.51,.39)*(c+.71*pair)+vec3f(2.84,.59,.041)*tip);
  }
  for(var i=0u;i<2u;i++){
    let b=F.fuse[i];
    if(b.w>.001){
      sum+=vec3f(29.,2.34,.539)*b.w*emitter(o,d,end,cone,b.xyz,.101);
    }
  }
  if(F.flash.w>.003){sum+=vec3f(23.,10.4,2.7)*F.flash.w*emitter(o,d,end,cone,F.flash.xyz,.138);}
  if(F.burst.w>=0.&&F.burst.w<.91){
    let t=F.burst.w;
    let hot=vec3f(24.,2.97,.64)*exp(-t*6.37)+vec3f(56.,36.,17.)*exp(-t*32.4);
    sum+=hot*emitter(o,d,end,cone,F.burst.xyz+vec3f(0.,t*.846,0.),.347+.46*t);
  }
  for(var i=0u;i<u32(F.transit.x);i++){
    let h=F.hazards[i];
    if(h.pressure.x!=1.){continue;}
    sum+=conflagration(h)*.327*emitter(o,d,end,cone,h.center.xyz+vec3f(0.,.61,0.),.417);
  }
  return sum;
}

// One tile can cover two 52 mm tubes and the gap between them. Integrate
// the visible area of the glass on the plane normal to the reflected ray.
struct GlossFootprint {
  origin:vec3f, ray:vec3f,
  pixel:f32, distance:f32, slope:f32 // half-angle, eye distance, roughness cone
}

fn tubeImage(p:vec3f,l:LampRay,f:GlossFootprint,phase:ptr<function,f32>)->vec4f{
  // Scene lamp() places the photometric centre 134 mm below the glass,
  // with an illumination segment spanning 86% of the fixture.
  let reach=length(l.axis.xyz);
  let axis=l.axis.xyz/reach;
  let up=normalize(vec3f(0.,1.,0.)-axis*axis.y);
  let centre=l.pos.xyz+.134*up;
  let shell=p-centre;
  let height=dot(shell,up);
  // p is the actual nearest opaque endpoint. Allow for the shade's lip
  // and the tube radius. A column in front still masks the lamp.
  let facing=dot(f.ray,up);
  if(height<-.06||facing<.02){return vec4f(0.);}
  let n=cross(f.ray,axis);
  let q=centre-f.origin;
  let s2=max(.0004,dot(n,n));
  let offset=dot(q,n);
  if(square(offset)>.25*s2){return vec4f(0.);}
  let sine=sqrt(s2);
  let side=n/sine;
  let tangent=cross(side,f.ray);
  let halfLength=reach/.86-.019;
  let along=dot(q,tangent);
  let t=dot(q-axis*clamp(along/sine,-halfLength,halfLength),f.ray);
  if(t<=0.||abs(along)>halfLength*sine+.52){return vec4f(0.);}

  // Project the rolled lips of the shade and clip the two glass intervals
  // to the opening. Count overlap only once from an oblique angle.
  let angle=facing/sine;
  let aperture=angle*vec2f(-.0975,.0975)-.027*dot(up,side);
  let shifts=.056*angle*vec2f(-1.,1.);
  let low=clamp(shifts-.026,aperture.xx,aperture.yy);
  let high=clamp(shifts+.026,aperture.xx,aperture.yy);
  let radius=(vec2f(min(high.x,low.y),high.y)-low)*.5;
  let span=max(.005,length(vec2f((f.distance+t)*f.pixel,t*f.slope)));
  let gap=max(0.,low.y-high.x);
  // Below two samples, merge the pair into one interval of equal area.
  // Subtract two cubic CDFs to integrate a compact parabolic filter.
  let merge=1.-smoothstep(2.*span,4.*span,.112*angle);
  let dx=offset/sine+low+radius+.5*gap*merge*vec2f(1.,-1.);
  let a=smoothstep(vec2f(-span),vec2f(span),dx+radius);
  let b=smoothstep(vec2f(-span),vec2f(span),dx-radius);
  let cap=min(0.,.018*sine+.05*dot(up,tangent)*sign(along));
  let edge=1.-smoothstep(-span,span,abs(along)-halfLength*sine-cap);
  let coverage=max(0.,a.x-b.x+a.y-b.y)*edge;
  let blend=smoothstep(.016,.039,span)*smoothstep(-.06,-.036,height);
  // On smooth surfaces, carry distance to the centreline in units of
  // half the tube spacing. A negative alpha tags it for readWorld. The
  // matching heat sample already stores the same unaltered eye depth.
  // Low uses filtered alpha in its fast path and keeps ordinary depth.
  if(F.lamp.w>.86&&f.slope<.009&&abs(along)<halfLength*sine+.28&&angle>.53&&abs(offset)<.44*facing){
    *phase=-8.-offset/(.056*facing);
  }

  // Linear glass emission for strip, worklight and flicker materials.
  // Apply their circuit and flicker before the usual mirror radiance cap.
  let warm=l.energy.b<.78*l.energy.r;
  var glass=select(vec3f(9.68,13.,12.23),vec3f(18.,9.64,3.49),warm);
  if(l.axis.w==1.){
    let duty=smoothstep(.15,.23,hash(vec2f(floor(F.eye.w*12.7),15.)));
    glass=vec3f(10.95,14.36,15.)*(.84*mix(.15,1.,duty)+.16*abs(sin(F.eye.w*62.)));
  }
  let emission=min(vec3f(7.),glass*circuit(select(l.circuit.x,.42,warm)));
  let housing=abs(dot(shell,cross(up,axis)))<.158&&
    abs(dot(shell,axis))<halfLength+.121&&abs(height)<.174;
  return vec4f(emission*coverage*blend,select(0.,blend,housing));
}

fn shadeHit(p:vec3f,m:MaterialHit,foot:GlossFootprint,phase:ptr<function,f32>)->vec3f{
  var envelope=vec3f(0.);
  var glow=m.glow;
  let n=m.normal;
  let uvz=F.sunMatrix*vec4f(p+n*.036,1.);
  let lit=textureSampleCompareLevel(sunDepth,compare,toUV(uvz),uvz.z-.000063);
  let cool=1.-smoothstep(.97,1.84,m.baked.r/max(m.baked.b,.001));
  let scale=mix(vec3f(1.),F.vapor.w*outdoorTint(F.vapor.w),.073+.857*cool);
  var light=m.baked*1.25*scale*(1.-F.key.z*.85)+vec3f(.005,.007,.011);
  light+=.8*F.energy.rgb*F.energy.w*lit*sat(dot(n,F.sun.xyz));
  let cell=min(vec2u(23,55),vec2u(max(vec2f(0),floor((p.xz+vec2f(24,56))*.5))));
  let offset=(cell.x+cell.y*24u)*24u;
  let count=lightIDs[offset];
  for(var j=0u;j<count;j++){
    let i=lightIDs[offset+j+1u];
    let l=lamps[i];
    if(l.circuit.y>.5){continue;}
    // Only the fixture itself gives up its unfiltered emission and its
    // own hot illumination. Other lighting and occluders remain intact.
    var direct=1.;
    if(foot.pixel>0.&&p.y>l.pos.y-.56&&dot(l.axis.xyz,l.axis.xyz)>.01){
      let tube=tubeImage(p,l,foot,phase);
      envelope+=tube.rgb;
      direct-=tube.a;
      glow*=direct;
    }
    let L=l.pos.xyz-p;
    let d2=dot(L,L);
    if(d2>=square(l.pos.w)||dot(n,L)<=0.){continue;}
    let dist=sqrt(d2);
    let map=textureSampleLevel(lampDepth,linearClamp,oct(-L/dist),i32(i),0.).x;
    let alpha=smoothstep(-.212,.028,square(map)*l.pos.w-dist+.03*dist);
    let atten=square(1.-d2/square(l.pos.w))/(d2+.116+square(l.energy.w));
    light+=l.energy.rgb*direct*circuit(l.circuit.x)*select(1.,l.circuit.w,l.circuit.w>0.)*atten*alpha*sat(dot(n,L/dist));
  }
  if(F.flash.w>.002){
    let d=F.flash.xyz-p;
    light+=vec3f(8.42,3.55,.873)*F.flash.w*sat(dot(n,normalize(d)))/(.339+dot(d,d));
  }
  for(var i=0u;i<2u;i++){
    let b=F.fuse[i];
    if(b.w<=.001){continue;}
    let d=b.xyz-p;
    let factor=sat(dot(n,normalize(d)))*(1.-smoothstep(8.,11.,length(d)));
    light+=vec3f(6.39,.297,.091)*b.w*factor*signalFactor(signalShadowMap,i32(i),d-n*.026)/(.531+dot(d,d));
  }
  if(F.burst.w>=0.&&F.burst.w<.91){
    let d=F.burst.xyz-p;
    let cosine=sat(dot(n,normalize(d+vec3f(0.,F.burst.w*.846,0.))));
    light+=flareRadiance(p)*cosine*signalFactor(signalShadowMap,2,d-n*.026);
  }
  if(F.sun.w>.5){
    let clip=F.torchMatrix*vec4f(p+n*.013,1.);
    if(clip.w>.09&&all(abs(clip.xy)<vec2f(clip.w))){
      let litTorch=textureSampleCompareLevel(toolDepth,compare,toUV(clip),clip.z/clip.w-.000077);
      light+=beam(p,false)*litTorch*sat(dot(n,normalize(F.lamp.xyz-p)));
    }
  }
  if(F.train.w>.001&&p.z>=F.train.z+.135){
    let clip=F.headlamps*vec4f(p,1.);
    if(clip.w>.133&&all(abs(clip.xy)<vec2f(clip.w))){
      let right=select(-.938,.938,p.x>F.train.x);
      let d=vec3f(F.train.x+right,.456,F.train.z+.135)-p;
      let litCoach=textureSampleCompareLevel(expressDepth,compare,toUV(clip),clip.z/clip.w-.000049);
      light+=frontRadiance(p)*litCoach*sat(dot(n,normalize(d)));
    }
  }
  return m.color*(light+glow)+.965*envelope;
}
fn reflectedSurface(id:vec2u,dim:vec2u)->vec4f{
  let uv=(vec2f(id)+.5)/vec2f(dim);
  let pixel=vec2u(uv*F.size.xy);
  let depth=readZ(camDepth,vec2i(pixel));
  if(depth>1.||depth<.00002){return vec4f(0);}
  let a=textureLoad(camPaint,pixel,0).a;
  if(a>.334){return vec4f(0);}
  let bits=textureLoad(camSurf,pixel,0).x;
  let n=surfaceNormal(bits);
  let p=position((vec2f(pixel)+.5)*F.size.zw,depth);
  let to=p-F.eye.xyz;
  let dist=length(to);
  if(dist>23.||dist<.069){return vec4f(0);}
  let dir=reflect(to/dist,n);
  // Prefer the full-resolution on-screen march for smooth, front-facing
  // rays whose first few metres stay safely inside the viewport.
  let clip=F.vp*vec4f(p+dir*4.7,1.);
  let edge=abs(toUV(clip)-.5);
  if(clip.w>.1&&max(edge.x,edge.y)<.33&&a>.189){return vec4f(0);}
  let o=p+n*.027;
  let range=16.;
  let coach=rollingHit(o,dir,range);
  let hit=rayStation(o,dir,coach.t);
  let actor=rayActors(o,dir,hit.t);
  let end=min(actor.t,hit.t);
  let reflected=volumeImage(o,dir,end,a,1.37/f32(dim.y));
  textureStore(reflectedFlames,id,vec4f(min(vec3f(32.),reflected),dist));
  var color=vec3f(0.);
  var phase=dist;
  if(actor.t<hit.t){
    let m=MaterialHit(actor.normal,actor.color,vec3f(.071,.055,.034),0.);
    color=shadeHit(o+dir*actor.t,m,GlossFootprint(),&phase);
  }else if(hit.face!=0u){
    let hitp=o+dir*hit.t;
    let level=clamp(1.3+log2(1.+(hit.t+dist)*(.18+a*1.674)),1.1,5.41);
    // Project the tile width at this FOV and angle from the optical axis.
    let pitch=.84*length(F.inverse[1].xyz)*dot(F.front.xyz,to/dist)/f32(dim.y);
    // The full-resolution resolve restores small ripple slopes. Keep
    // larger wakes, broken stone and all actual intersection rays intact.
    let smoothWater=(1.-smoothstep(.012,.036,length(n.xz)))*step(.99,n.y)*
      (1.-smoothstep(.084,.149,a))*select(.62,1.,F.lamp.w>.86);
    let axis=normalize(mix(n,vec3f(0.,1.,0.),smoothWater));
    let beam=reflect(to/dist,axis);
    let foot=GlossFootprint(o,beam,pitch,dist,a*a*.54);
    color=shadeHit(hitp,raySurface(hit,dir,level,true),foot,&phase);
  }else if(coach.face!=0u){
    let p1=o+dir*coach.t;
    let passenger=shadeHit(p1,rollingMaterial(coach,dir,p1),GlossFootprint(),&phase);
    color=passenger/(1.+lum(passenger)*.47);
  }else{return vec4f(0);}
  return vec4f(min(color,vec3f(7.)),phase);
}
@compute @workgroup_size(8,8) fn reflectStation(@builtin(global_invocation_id) id:vec3u){
  let dim=textureDimensions(mirrorField);
  if(all(id.xy<dim)){
    textureStore(reflectedFlames,id.xy,vec4f(0.));
    textureStore(mirrorField,id.xy,reflectedSurface(id.xy,dim));
  }
}
