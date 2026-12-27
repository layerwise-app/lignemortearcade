// One metre world-locked cells. Trilinear reconstruction of RGB and its
// first directional moment avoids a noisy one-ray estimate per full pixel.
// Only the front face of a bounce patch can illuminate a cell.
struct Patch { p:vec4f, n:vec4f, energy:vec4f }
@group(1) @binding(0) var<storage,read> irradiated:array<Patch>;
@group(1) @binding(1) var outgoing:texture_storage_3d<rgba16float,write>;
@group(1) @binding(2) var<storage,read> depths:array<f32>;

fn transfer(i:u32,d:vec3f,r:f32)->f32{
  let uv=clamp(oct(d)*8.-.5,vec2f(0),vec2f(6.999));
  let a=vec2u(uv);
  let j=i*64u+a.x+a.y*8u;
  let limit=vec4f(depths[j],depths[j+1u],depths[j+8u],depths[j+9u]);
  let fuzz=.19+.147*r;
  // The low angular resolution represents a cone of directions. Filter
  // four comparisons rather than blurring depths across a wall.
  let result=smoothstep(vec4f(r-fuzz),vec4f(r+.063),limit);
  let w=fract(uv);
  return mix(mix(result.x,result.y,w.x),mix(result.z,result.w,w.x),w.y);
}

var<workgroup> patches:array<atomic<u32>,24>;
@compute @workgroup_size(4,4,4) fn gather(@builtin(global_invocation_id) id:vec3u,
  @builtin(workgroup_id) brick:vec3u, @builtin(local_invocation_index) lane:u32){
  let dim=textureDimensions(outgoing)/vec3u(1,2,1);
  let p=vec3f(id)-.5*vec3f(dim)+floor(F.eye.xyz);
  var rgb=vec3f(0.);
  var axis=vec3f(0.);
  // Each lane checks a source patch against the whole 4 m brick.
  // Sphere versus box and the emitter half-space are both conservative.
  // A pair of words per source preserves the original sum order.
  let center=vec3f(brick*4u)+vec3f(1.5)-.5*vec3f(dim)+floor(F.eye.xyz);
  let sources=u32(F.paths.y);
  for(var source=0u;source<sources;source++){
    let candidate=irradiated[source*64u+lane];
    if(candidate.p.w<.5){continue;}
    let offset=center-candidate.p.xyz;
    let closest=max(abs(offset)-1.5,vec3f(0.));
    if(dot(closest,closest)>70.01){continue;}
    if(dot(offset,candidate.n.xyz)+dot(abs(candidate.n.xyz),vec3f(1.5))<-.00001){continue;}
    atomicOr(&patches[source*2u+(lane>>5u)],1u<<(lane&31u));
  }
  workgroupBarrier();
  for(var word=0u;word<sources*2u;word++){
    var mask=atomicLoad(&patches[word]);
    while(mask!=0u){
      let i=word*32u+firstTrailingBit(mask);
      mask&=mask-1u;
      let v=irradiated[i];
      let d=p-v.p.xyz;
      let d2=dot(d,d);
      if(d2>=70.){continue;}
      let l=d*inverseSqrt(max(.033,d2));
      let cosine=dot(v.n.xyz,l);
      if(cosine<=0.){continue;}
      var radiance=cosine*square(1.-d2/70.)/(.941+d2);
      if(F.paths.w>.5&&v.energy.w>=.00007&&d2>.079){
        radiance*=transfer(i,d,sqrt(d2));
      }
      rgb+=v.energy.rgb*radiance;
      axis-=l*(v.energy.w*radiance);
    }
  }
  // Delay normalisation until after spatial interpolation.
  textureStore(outgoing,id,vec4f(rgb,lum(rgb)));
  textureStore(outgoing,id+vec3u(0,dim.y,0),vec4f(axis,0.));
}
