struct GBuffer {
 @location(0) paint:vec4f,
 @location(1) normal:u32,
 @location(2) light:u32,
}
// Cotangent frame handles mirrored UVs and both static and skinned normals.
fn mappedNormal(n:vec3f,p:vec3f,uv:vec2f,xy:vec2f)->vec3f {
  let q1=dpdx(p);
  let q2=dpdy(p);
  let st1=dpdx(uv);
  let st2=dpdy(uv);
  let q1perp=cross(q2,n);
  let q2perp=cross(n,q1);
  let t=q1perp*st1.x+q2perp*st2.x;
  let b=q1perp*st1.y+q2perp*st2.y;
  let scale=select(-1.,1.,dot(cross(q1,q2),n)>0.)*inverseSqrt(max(1.e-23,max(dot(t,t),dot(b,b))));
  let z=sqrt(max(.068,1.-dot(xy,xy)));
  return normalize(n*z+(t*xy.x+b*xy.y)*scale);
}
// Convolve the microfacet lobe with the pixel footprint of this
// triangle's normal field. Small metal facets sparkle only when resolved.
fn filteredRoughness(r:f32,n:vec3f)->f32{
  let u=dpdx(n);
  let v=dpdy(n);
  let variance=min(.047,.062*(dot(u,u)+dot(v,v)));
  return sqrt(sqrt(square(square(r))+variance));
}
fn flicker(time:f32)->f32{
  return mix(.15,1.,smoothstep(.15,.23,hash(vec2f(floor(time*12.7),15.))))*.84+.16*abs(sin(time*62.));
}
