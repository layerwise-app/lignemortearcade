// Stratified rays at each live source. Each hit is a small, oriented patch
// of reflected radiance with flux weighted by the source's solid angle.
struct Emitter { p:vec4f, axis:vec4f, intensity:vec4f }
struct Patch { p:vec4f, n:vec4f, energy:vec4f }
struct Emitters { sources:array<Emitter,12>, update:vec4u }
@group(3) @binding(0) var<uniform> live:Emitters;
@group(3) @binding(3) var<storage,read_write> response:array<vec4f>;
@group(3) @binding(1) var<storage,read_write> irradiated:array<Patch>;

@compute @workgroup_size(64) fn illuminate(@builtin(global_invocation_id) id:vec3u){
  let i=id.x;
  let bit=1u<<(i/64u);
  if((live.update.x&bit)==0u){return;}
  let samples=live.update.z;
  if(i%64u>=samples){
    irradiated[i].p.w=0.;
    return;
  }
  let s=live.sources[i/64u];
  if((live.update.y&bit)!=0u){
    let offset=f32(i%64u)+.5;
    let a=offset*2.39996323+s.axis.w;
    let z=1.-s.p.w*(offset/f32(samples));
    let r=sqrt(max(0.,1.-z*z));
    let unit=s.axis.xyz;
    let axis=select(vec3f(0,1,0),vec3f(0,0,1),abs(unit.y)>.963);
    let side=normalize(cross(unit,axis));
    let direction=unit*z+(side*cos(a)+cross(unit,side)*sin(a))*r;
    let reach=coachContact(s.p.xyz,direction,17.);
    let hit=rayStation(s.p.xyz,direction,reach);
    if(hit.face==0u){
      irradiated[i]=Patch(vec4f(0),vec4f(0),vec4f(0));
      return;
    }
    let mat=raySurface(hit,direction,4.7,false);
    // A cosine profile for the beam, uniform intensity for an omni light.
    let angular=select(.21+1.33*square(1.-offset/f32(samples)),1.,s.p.w>=1.99);
    let attenuation=angular*hit.t*hit.t/(s.intensity.w+hit.t*hit.t);
    let p=s.p.xyz+direction*hit.t;
    response[i]=vec4f(mat.color,attenuation);
    irradiated[i]=Patch(vec4f(p+mat.normal*.055,1.),vec4f(mat.normal,1.),vec4f(0));
  }
  // A flickering source can reuse both segments and the surface response.
  // A patch that was too dim to cast occlusion rays needs its first map.
  let v=irradiated[i];
  if(v.p.w<.5){return;}
  let power=response[i].rgb*s.intensity.rgb*(s.p.w*2./f32(samples))*response[i].w;
  irradiated[i].n.w=select(0.,1.,v.energy.w<.00007);
  irradiated[i].energy=vec4f(power,lum(power));
}

@group(3) @binding(2) var<storage,read_write> visibility:array<f32>;
// A small octahedral depth map at each live bounce. Neighbouring ray lanes
// share their origin. An opaque train can block both segments of a light path.
@compute @workgroup_size(8,8) fn patchVisibility(@builtin(workgroup_id) group:vec3u,
                                                 @builtin(local_invocation_id) id:vec3u){
  let source=group.x/live.update.z;
  if((live.update.x&(1u<<source))==0u){return;}
  let index=source*64u+(group.x%live.update.z);
  let v=irradiated[index];
  if(v.p.w<.5||v.n.w<.5||v.energy.w<.00007){return;}
  let d=unOct((vec2f(id.xy)+.5)*.25-1.);
  let p=v.p.xyz;
  var reach=8.5;
  if(dot(d,v.n.xyz)>.003){
    reach=rayStation(p,d,coachContact(p,d,reach)).t;
  }
  visibility[index*64u+id.x+8u*id.y]=reach;
}
