// Line-integral shadowing from moving bodies. The octahedral maps are
// independent of the static signal map, which can stay cached between shots.
@group(1) @binding(0) var<storage,read> castGrid:ContactGrid;
@group(1) @binding(1) var shadowPlanes:texture_storage_2d_array<rgba8unorm,write>;

fn shadowDistance(o:vec3f,d:vec3f,far:f32)->f32{
  var best=12.;
  var bits=castGrid.cells[lightCell(o)];
  if(far>3.){bits|=castGrid.cells[lightCell(o+d*min(6.7,far))];}
  while(any(bits!=vec2u(0))){
    let actor=pop(&bits);
    let b=castGrid.bounds[actor];
    let v=b.xyz-o;
    let miss=v-d*clamp(dot(v,d),0.,min(best,far));
    if(dot(miss,miss)>square(b.w+.08)){continue;}
    for(var j=0u;j<12u;j++){
      let c=castGrid.limbs[actor*12u+j];
      if(c.base.w<.001){continue;}
      let a=c.base.xyz-o;
      let u=dot(d,c.axis.xyz);
      let h=sat((dot(a,d)*u-dot(a,c.axis.xyz))*c.axis.w/max(.0001,1.-u*u*c.axis.w));
      let q=a+c.axis.xyz*h;
      let z=dot(d,q);
      if(z<.044||z-c.base.w>=best){continue;}
      let r=q-z*d;
      let gap=square(c.base.w*1.07+.005)-dot(r,r);
      if(gap>=0.){best=min(best,max(.02,z-sqrt(gap)));}
    }
  }
  return best;
}
@compute @workgroup_size(8,8,1)
fn silhouetteShadow(@builtin(global_invocation_id) id:vec3u){
  if((u32(F.vapor.x)&(1u<<id.z))==0u){return;}
  let size=textureDimensions(shadowPlanes);
  let dir=unOct((vec2f(id.xy)+.5)*2./vec2f(size)-1.);
  let site=F.airLights[id.z].source;
  let depth=shadowDistance(site.xyz,dir,min(site.w,11.));
  textureStore(shadowPlanes,id.xy,id.z,vec4f(depth/12.,0.,0.,1.));
}
