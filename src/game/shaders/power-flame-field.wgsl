// Rebuild from unmodified half-float volumes, never from the previous
// frame. Lamp failure removes the full path contribution. A flickering
// fire adds or removes only the difference from its mean flux.
struct Field {
  ambient: vec3f,
  dirX: vec3f,
  dirY: vec3f,
  dirZ: vec3f,
  direct: vec3f,
}
struct DeviceLight { position:vec4f, energy:vec4f, axis:vec4f, circuit:vec4f }
@group(0) @binding(0) var<storage,read> normal:array<vec2u>;
@group(0) @binding(1) var<storage,read> emergency:array<vec2u>;
@group(0) @binding(2) var<storage,read> contributions:array<u32>;
@group(0) @binding(3) var<storage,read> sources:array<DeviceLight>;
@group(0) @binding(4) var field:texture_storage_3d<rgba16float,write>;
@group(0) @binding(5) var alternate:texture_storage_3d<rgba16float,write>;

@group(0) @binding(6) var<storage,read> sites:array<u32>;

fn rgb(c:vec2u)->vec3f {
  return vec3f(unpack2x16float(c.x),unpack2x16float(c.y).x);
}
fn contribution(at:u32, base:Field)->Field {
  let a=unpack4x8unorm(contributions[at]).rgb;
  let r=contributions[at+1u];
  let g=contributions[at+2u];
  let b=contributions[at+3u];
  let color=a*a*(base.ambient+.003);
  let mx=unpack4x8snorm(r).rgb;
  let my=unpack4x8snorm(g).rgb;
  let mz=unpack4x8snorm(b).rgb;
  let power=vec3f(vec3u(r,g,b)>>vec3u(24))/255.;
  return Field(color,2.*color*vec3f(mx.x,my.x,mz.x),2.*color*vec3f(mx.y,my.y,mz.y),
    2.*color*vec3f(mx.z,my.z,mz.z),power*power*(base.direct+.125));
}
fn vary(a:Field,b:Field,gain:vec3f)->Field{
  return Field(a.ambient+b.ambient*gain,a.dirX+b.dirX*gain,a.dirY+b.dirY*gain,
    a.dirZ+b.dirZ*gain,a.direct+b.direct*gain);
}
@compute @workgroup_size(4,4,4)
fn updatePower(@builtin(global_invocation_id) id:vec3u){
  let dim=textureDimensions(alternate)/vec3u(1,1,5);
  if(any(id>=dim)){return;}
  let i=id.x+(id.y+id.z*dim.y)*dim.x;
  relight(id,i,dim);
}
@compute @workgroup_size(64)
fn updateFlames(@builtin(global_invocation_id) id:vec3u){
  if(id.x>=sites[0]){return;}
  let dim=textureDimensions(alternate)/vec3u(1,1,5);
  let i=sites[id.x+1u];
  relight(vec3u(i%dim.x,(i/dim.x)%dim.y,i/(dim.x*dim.y)),i,dim);
}
fn relight(id:vec3u,i:u32,dim:vec3u){
  let d=dim.x*dim.y*dim.z;
  let base=Field(rgb(normal[i]),rgb(normal[i+d]),rgb(normal[i+2u*d]),rgb(normal[i+3u*d]),rgb(normal[i+4u*d]));
  let backup=Field(rgb(emergency[i]),rgb(emergency[i+d]),rgb(emergency[i+2u*d]),rgb(emergency[i+3u*d]),rgb(emergency[i+4u*d]));
  var a=base;
  var b=backup;
  let end=contributions[i+1u];
  for(var k=contributions[i];k<end;k+=8u){
    let source=contributions[k]>>24u;
    let relay=sources[source].circuit;
    var gain=vec3f(select(select(0.,relay.w-1.,relay.w>0.),-1.,relay.y>.5));
    if(source+1u==arrayLength(&sources)){
      let tint=mix(vec3f(.62,.85,1.31),vec3f(1.),sqrt(relay.w));
      gain=tint*relay.w-1.;
    }
    if(any(gain!=vec3f(0.))){
      a=vary(a,contribution(k,base),gain);
      b=vary(b,contribution(k+4u,backup),gain);
    }
  }
  let plane=vec3u(0,0,dim.z);
  textureStore(field,id,vec4f(max(a.ambient,vec3f(0)),1.));
  textureStore(field,id+plane,vec4f(a.dirX,0.));
  textureStore(field,id+2u*plane,vec4f(a.dirY,0.));
  textureStore(field,id+3u*plane,vec4f(a.dirZ,0.));
  textureStore(field,id+4u*plane,vec4f(max(a.direct,vec3f(0)),0.));
  textureStore(field,id+5u*plane,vec4f(base.ambient,1.));
  textureStore(alternate,id,vec4f(max(b.ambient,vec3f(0)),1.));
  textureStore(alternate,id+plane,vec4f(b.dirX,0.));
  textureStore(alternate,id+2u*plane,vec4f(b.dirY,0.));
  textureStore(alternate,id+3u*plane,vec4f(b.dirZ,0.));
  textureStore(alternate,id+4u*plane,vec4f(max(b.direct,vec3f(0)),0.));
}
