// The close simulation hands off to instanced cartridge meshes. Rotate both
// normal and position with the exact final pose of the simulated shell.
struct Rim { p:vec4f, n:vec4f }
struct Round { center:vec4f, q:vec4f }
@group(1) @binding(0) var<storage,read> profiles:array<Rim>;
@group(1) @binding(1) var<storage,read> rounds:array<Round>;
@group(2) @binding(0) var alloy:texture_2d<f32>;
@group(2) @binding(1) var tooling:texture_2d<f32>;
@group(2) @binding(2) var finish:texture_2d<f32>;
struct Casing {
  @builtin(position) clip:vec4f,
  @location(0) p:vec3f,
  @location(1) n:vec3f,
  @location(2) uv:vec2f,
}
fn orient(q:vec4f,p:vec3f)->vec3f {
  return p+2.*cross(q.xyz,cross(q.xyz,p)+q.w*p);
}
@vertex fn brass(@builtin(vertex_index) i:u32,@builtin(instance_index) index:u32)->Casing {
  let shell=rounds[index];
  let vertex=profiles[i+u32(shell.center.w)];
  let p=orient(shell.q,vertex.p.xyz)+shell.center.xyz;
  let n=orient(shell.q,vertex.n.xyz);
  return Casing(F.vp*vec4f(p,1.),p,n,vec2f(vertex.p.w+fract(shell.center.w),vertex.n.w));
}
@fragment fn spent(v:Casing)->GBuffer {
  let surface=textureSample(alloy,linearWrap,v.uv).rgb;
  let texture=textureSample(tooling,linearWrap,v.uv).xy;
  let orm=textureSample(finish,linearWrap,v.uv);
  let n=mappedNormal(normalize(v.n),v.p,v.uv,texture*2.-1.);
  let r=filteredRoughness(max(.18,orm.y),n);
  return GBuffer(vec4f(surface,r),packSurface(n,orm.z,true),packLight(vec3f(0.),orm.r,false));
}

struct Flake {
  @builtin(position) clip:vec4f,
  @location(0) @interpolate(flat) n:vec3f,
  @location(1) @interpolate(flat) pigment:vec4f,
  @location(2) @interpolate(flat) rough:f32,
}
@vertex fn chip(@builtin(vertex_index) i:u32,@builtin(instance_index) index:u32)->Flake {
  let slot=rounds[index];
  let shape=slot.center.w;
  let v=profiles[i+u32(shape)*96u];
  let p=orient(slot.q,v.p.xyz*fract(shape))+slot.center.xyz;
  let color=unpack4x8unorm(bitcast<u32>(v.p.w));
  return Flake(F.vp*vec4f(p,1.),orient(slot.q,v.n.xyz),color,v.n.w);
}
@fragment fn flake(v:Flake)->GBuffer {
  let n=v.n;
  let color=v.pigment.rgb;
  let enamel=v.rough<.47;
  let finish=filteredRoughness(v.rough,n);
  let ao=select(.73,.88,enamel);
  return GBuffer(vec4f(color*.68,finish),packSurface(n,v.pigment.a,true),packLight(vec3f(0.),ao,false));
}
