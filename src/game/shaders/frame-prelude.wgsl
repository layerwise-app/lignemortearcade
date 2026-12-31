struct Failure { center:vec4f, axis:vec4f, point:vec4f }
struct Area { center:vec4f, pressure:vec4f }
struct Hearth { base:vec4f, flame:vec4f } // position, size, flux, airflow, light index, aperture
struct AirLight { source:vec4f, rgb:vec4f }
struct Frame {
  vp: mat4x4f,
  inverse: mat4x4f,
  prev: mat4x4f,
  camera: mat4x4f,
  hand: mat4x4f,
  handInverse: mat4x4f,
  sunMatrix: mat4x4f,
  torchMatrix: mat4x4f,
  eye: vec4f,
  front: vec4f,
  size: vec4f,
  sun: vec4f,
  energy: vec4f,
  sky: vec4f,
  flash: vec4f,
  effects: vec4f,
  probes: vec4f,
  tuning: vec4f,
  lens: vec4f,
  screen: vec4f,
  time: vec4f,
  lamp: vec4f,
  extra: vec4f,
  fuse: array<vec4f,2>,
  optics: vec4f,
  nearby: mat4x4f,
  equipment: mat4x4f,
  secondary: mat4x4f,
  key: vec4f,
  health: vec4f,
  stains: array<vec4f,3>,
  burst: vec4f,
  refresh: vec4f,
  wakes: array<vec4f,8>,
  fire: array<vec4f,2>,
  drops: array<vec4f,6>,
  train: vec4f,         // track, centre, front, beam intensity
  crossing: vec4f,      // aperture, speed, lamp pulse, surge
  transit: vec4f,       // active areas, bullet holes, turbulence, vibration
  hotspot: vec4f,
  rush: vec4f,          // overdrive, spray, activation pulse, motion setting
  service: vec4f,       // zone lifetime, alarm, stopping, broken relay
  hazards: array<Area,14>,
  strikes: array<vec4f,16>,
  hearths: array<Hearth,6>,
  vapor: vec4f, // shadow layer mask, local light count, quality, daylight
  airLights: array<AirLight,8>,
  subpixel: vec4f,
  previousEye: vec4f,
  travel: vec4f,      // train z, door displacement, continuous service, flash delta
  suspension: array<vec4f,3>,
  previousGun: mat4x4f,
  previousHand: mat4x4f,
  headlamps: mat4x4f,
  paths: vec4f,         // mirror toggle, bounce source count, remaining fraction, patch visibility
  switchboard: vec4f,
  failures: array<Failure,55>, // 48 fixtures, then the 7 supply crates that are not fully lit
}
@group(0) @binding(0) var<uniform> F:Frame;
@group(0) @binding(1) var linearClamp:sampler;
@group(0) @binding(2) var linearWrap:sampler;
@group(0) @binding(3) var compare:sampler_comparison;
const PI=3.14159265359;
fn sat(a:f32)->f32 {return clamp(a,0.,1.);}
fn square(a:f32)->f32 {return a*a;}
fn lum(a:vec3f)->f32 {return dot(a,vec3f(.2126,.7152,.0722));}
fn pow5(a:f32)->f32 {return a*a*a*a*a;}
// During a changeover there is a short delay before the auxiliary bus picks up.
fn outdoorTint(day:f32)->vec3f {
  return mix(vec3f(.62,.85,1.31),vec3f(1.),sqrt(day));
}
fn circuit(level:f32)->f32{
  return mix(1.,level,select(F.key.z,F.key.w,level>1.));
}
// Distance to the glass envelope of a tube or bulb, in world metres.
fn lampOffset(f:Failure,p:vec3f)->vec3f {
  let q=p-f.center.xyz;
  return q-f.axis.xyz*clamp(dot(q,f.axis.xyz)*f.axis.w,-1.,1.);
}
// A supply crate with nothing to give is dimmed, not broken. Its stamp
// tells it apart from a failed fixture and point.x holds its level.
const SUPPLY_LAMP=-.25;
fn lampRemainder(f:Failure)->f32 {
  return select(0.,f.point.x,f.point.w==SUPPLY_LAMP);
}
fn flareRadiance(p:vec3f)->vec3f {
  let t=F.burst.w;
  let d=F.burst.xyz+vec3f(0.,t*.846,0.)-p;
  let r2=dot(d,d);
  let plume=vec3f(21.3,1.72,.274)*exp(-t*6.37);
  let flash=vec3f(86.,46.,22.)*exp(-t*32.4);
  return (flash+plume)*square(sat(1.-r2/111.))/(.52+r2);
}
fn hash(v:vec2f)->f32 {
  var p=fract(vec3f(v.xyx)*.1031);
  p+=dot(p,p.yzx+33.33);
  return fract((p.x+p.y)*p.z);
}
fn ign(p:vec2f)->f32 {return fract(52.982*radians(57.29578)*fract(dot(p,vec2f(.06711056,.00583715))));}
fn noise(st:vec2f)->f32 {
  let i=floor(st);let u=fract(st);let s=u*u*(3.-2.*u);
  return mix(mix(hash(i),hash(i+vec2f(1,0)),s.x),mix(hash(i+vec2f(0,1)),hash(i+1.),s.x),s.y);
}
fn unOct(o:vec2f)->vec3f{
  var n=vec3f(o,1.-dot(abs(o),vec2f(1)));
  if(n.z<0.){ n=vec3f((1.-abs(n.yx))*select(vec2f(-1),vec2f(1),n.xy>=vec2f(0)),n.z); }
  return normalize(n);
}
fn oct(n:vec3f)->vec2f{
  let q=n.xy/dot(abs(n),vec3f(1));
  return .5+.5*select((1.-abs(q.yx))*select(vec2f(-1),vec2f(1),q>=vec2f(0)),q,n.z>=0.);
}
// An octahedral unit normal, metal fraction and motion flag share one word.
// Reserve the upper octahedral code so flat axes, including zero, are exact.
fn packSurface(n:vec3f,metal:f32,moving:bool)->u32{
  let b=vec2u(round(oct(n)*4094.));
  return b.x|(b.y<<12u)|(u32(round(sat(metal)*select(127.,31.,moving)))<<24u)|(u32(moving)<<31u);
}
fn surfaceNormal(bits:u32)->vec3f{
  let b=vec2u(bits,bits>>12u)&vec2u(4095u);
  return unOct((vec2f(b)-2047.)/2047.);
}
// Moving stock uses the top two metal bits for its rigid motion group.
// Static material precision is unchanged. Skinned actors use group 0.
fn packCoach(n:vec3f,metal:f32,part:vec4f)->u32 {
  if(part.x!=1.){return packSurface(n,metal,true);}
  let group=select(select(1u,2u,part.y<-.5),3u,part.y>.5);
  return (packSurface(n,metal,true)&0x80ffffffu)|(group<<29u)|(u32(round(sat(metal)*31.))<<24u);
}
fn rigidGroup(bits:u32)->u32{return select(0u,(bits>>29u)&3u,(bits&0x80000000u)!=0u);}
fn surfaceMetal(bits:u32)->f32{
  let mask=select(127u,31u,(bits&0x80000000u)!=0u);
  return f32((bits>>24u)&mask)/f32(mask);
}
fn isMoving(bits:u32)->bool{return (bits>>31u)!=0u;}
// Shared exponent for positive linear irradiance. Seven bits for each
// mantissa, five for scale, five for ambient occlusion and one for skin.
// The scale follows the brightest component even in very dark corners.
fn packLight(li:vec3f,ao:f32,skin:bool)->u32{
  let peak=max(0.,max(max(li.r,li.g),li.b));
  // Reserve the highest exponent for previous-pose data. Even the
  // headlamp's central filament is well below the new 32,768 limit.
  let e=clamp(bitcast<u32>(peak)>>23u,111u,141u)-111u;
  let scale=127.*bitcast<f32>((142u-e)<<23u);
  let rgb=vec3u(round(clamp(li*scale,vec3f(0),vec3f(127))));
  return rgb.x|(rgb.y<<7u)|(rgb.z<<14u)|(e<<21u)|(u32(round(sat(ao)*31.))<<26u)|(u32(skin)<<31u);
}
// A zero mantissa at exponent 29 marks thin newsprint. It decodes to
// no emission and full AO. Exponents 1 and 30 mark skin and casings.
const newsprintLight=(31u<<26u)|(29u<<21u);
// Store object velocity only on non-emitting moving fragments. Exponent
// 31 is beyond the brightest surface in this scene. The remaining 21
// bits retain the torch marker and two signed, quadratic pixel offsets.
// Near zero, subpixel resolution is better than 1/100 of a pixel.
fn hasMotion(bits:u32)->bool{return (bits&(31u<<21u))==(31u<<21u);}
fn motionLight(bits:u32,delta:vec2f)->u32{
  let u=sign(delta)*sqrt(abs(delta)/1024.);
  let encoded=vec2u(round(clamp(u,vec2f(-1.),vec2f(1.))*511.+511.));
  return (bits&0xfc000000u)|(31u<<21u)|((bits>>1u)&(1u<<20u))|encoded.x|(encoded.y<<10u);
}
fn pixelVelocity(bits:u32)->vec2f{
  let v=(vec2f(vec2u(bits,bits>>10u)&vec2u(1023u))-511.)/511.;
  return v*abs(v)*1024.;
}
fn emissionTag(bits:u32)->u32{
  return (bits&0xfc000000u)|((bits<<1u)&(1u<<21u));
}
fn unpackLight(bits:u32)->vec4f{
  let e=(bits>>21u)&31u;
  let rgb=vec3u(bits,bits>>7u,bits>>14u)&vec3u(127);
  return vec4f(vec3f(rgb)*(bitcast<f32>((112u+e)<<23u)/127.),f32((bits>>26u)&31u)/31.);
}
fn toUV(p:vec4f)->vec2f{return p.xy/p.w*vec2f(.5,-.5)+.5;}
fn fromUV(uv:vec2f)->vec2f{return uv*vec2f(2,-2)+vec2f(-1,1);}
// Viewports split the reversed-Z attachment after clipping. Decode once
// to [0,1] for station depths and (1,2] for the first-person projection.
fn readZ(tex:texture_depth_2d,pixel:vec2i)->f32{
  return 2.*textureLoad(tex,pixel,0);
}
fn viewDistance(z:f32)->f32{
  return 1./(F.inverse[2].w*z+F.inverse[3].w);
}
fn position(uv:vec2f,z:f32)->vec3f {
  let a=F.inverse*vec4f(fromUV(uv),z,1);
  return a.xyz/a.w;
}
fn handPos(uv:vec2f,z:f32)->vec3f {
  let a=F.handInverse*vec4f(fromUV(uv),z-1.,1);
  return (F.camera*vec4f(a.xyz/a.w,1)).xyz;
}
fn fogColor(d:vec3f)->vec3f {
  let cosTheta=sat(dot(d,F.sun.xyz));
  return F.sky.rgb*(.62+max(d.y,0.)*.63+pow(cosTheta,30.)*1.6)+F.energy.rgb*20.*smoothstep(.9988,.99998,cosTheta);
}
struct FullVertex {
  @builtin(position) pixel:vec4f,
  @location(0) uv:vec2f
}
@vertex fn fullscreen(@builtin(vertex_index) n:u32)->FullVertex {
  let uv=vec2f(f32((n<<1u)&2u),f32(n&2u));
  return FullVertex(vec4f(fromUV(uv),0,1),uv);
}

// Live lights and the train share the same positions and spectra on
// direct, volumetric and reflected paths. Both halogens graze the ballast.
fn frontRadiance(p:vec3f)->vec3f {
  let dz=p.z-F.train.z-.135;
  if(dz<0.||dz>51.||abs(p.x-F.train.x)>2.+dz*.54){return vec3f(0.);}
  let dx=abs(p.x-F.train.x)-.938;
  let h=p.y-.456;
  let travel=.69+dz;
  let off=vec2f(dx-dz*.057,(h+.058*dz)*1.27);
  let rad2=dot(off,off)/square(travel);
  let fringe=1.-smoothstep(.058,.261,rad2);
  let center=1.-smoothstep(.0023,.052,rad2);
  let shoulder=1.-smoothstep(.114,.18,rad2);
  let cone=(center+.128*fringe+.059*shoulder)*F.train.w;
  let strength=152.*cone/(3.34+square(dz)+square(dx)+square(h));
  return vec3f(.981,.838,.649)*strength*(1.-smoothstep(24.,51.,dz));
}
fn carLocal(z:f32)->f32 {
  let local=z-F.train.y;
  return local-15.36*clamp(round(local/15.36),-1.,1.);
}
fn panelLocal(z:f32)->f32 {
  let local=carLocal(z);
  return local-5.22*clamp(round(local/5.22),-1.,1.);
}
fn beam(p:vec3f,hand:bool)->vec3f{
  let v=p-F.lamp.xyz;
  let dist2=dot(v,v);
  let c=F.torchMatrix*vec4f(p,1.);
  if(c.w<=.09||dist2>1400.){return vec3f(0);}
  let q=c.xy/c.w;
  let r=length(q);
  if(r>1.){return vec3f(0);}
  let spill=(1.-smoothstep(.41,.97,r))*.129;
  let core=1.-smoothstep(.104,.342,r);
  let edge=exp(-abs(r-.373)*119.)*.037;
  let profile=core+spill+edge+.017*sin(r*132.)*core;
  let falloff=32./(11.25+dist2)*(1.-smoothstep(617.,1400.,dist2));
  return vec3f(.874,.944,1.065)*falloff*profile;
}
fn conflagration(m:Area)->vec3f {
  let p=m.pressure;
  let burst=exp(-p.y*9.);
  let needle=.83+.42*noise(vec2f(m.center.x*3.69,F.time.x*16.));
  return (vec3f(8.12,1.68,.32)*needle*p.z+vec3f(268.,82.,21.)*burst);
}
// Decode and compare individual samples before interpolation so a distant
// surface cannot fill in the near silhouette with light.
fn signalFactor(signalDepth:texture_2d_array<f32>,i:i32,toSource:vec3f)->f32{
  if(F.refresh.w<.5){return 1.;}
  let distance=length(toSource);
  if(distance>=11.){return .0;}
  if(distance<.061){return 1.;}
  let uv=oct(-toSource);
  let u=textureGather(0,signalDepth,linearClamp,uv,i);
  let v=textureGather(1,signalDepth,linearClamp,uv,i);
  let field=(u+v*256.)*(255./5957.);
  let delta=.027+distance*.029;
  let lit=smoothstep(vec4f(-delta),vec4f(.5*delta),field-distance+delta);
  let t=fract(uv*vec2f(textureDimensions(signalDepth))-.5);
  return mix(mix(lit.w,lit.z,t.x),mix(lit.x,lit.y,t.x),t.y);
}
