// A packed directional shadow map for the thrown flare, the flare still
// in hand and the pressure flash. Stored layers survive stationary frames.
@group(3) @binding(0) var buffer:texture_storage_2d_array<rgba8unorm,write>;
@compute @workgroup_size(8,8,1) fn signalShadow(@builtin(global_invocation_id) id:vec3u){
  if(F.refresh[id.z]<.5){return;}
  let size=textureDimensions(buffer);
  let uv=(vec2f(id.xy)+.5)/vec2f(size);
  var p=F.burst.xyz;
  if(id.z<2u){p=F.fuse[id.z].xyz;}
  let d=unOct(uv*2.-1.);
  let m=rayStation(p,d,coachContact(p,d,11.)).t;
  // Pack 16-bit metres into R and G to avoid filtering a silhouette.
  let t=u32(min(65535.,m*5957.));
  textureStore(buffer,id.xy,id.z,vec4f(f32(t&255u),f32(t>>8u),0.,255.)/255.);
}
