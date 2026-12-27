@group(1) @binding(0) var src:texture_2d<f32>;
@group(1) @binding(1) var soft:texture_2d<f32>;
fn tent(uv:vec2f,image:texture_2d<f32>,size:f32)->vec3f{
  let d=vec2f(.762*size)/vec2f(textureDimensions(image));
  let k=d*vec2f(1,-1);
  let c=textureSampleLevel(image,linearClamp,uv,0).rgb;
  let q=textureSampleLevel(image,linearClamp,uv+d,0).rgb+textureSampleLevel(image,linearClamp,uv-d,0).rgb+
    textureSampleLevel(image,linearClamp,uv-k,0).rgb+textureSampleLevel(image,linearClamp,uv+k,0).rgb;
  return (c*2.+q)/6.;
}
@fragment fn down(v:FullVertex)->@location(0) vec4f{
  return vec4f(tent(v.uv,src,1.34),1.);
}
// Scatter light in proportion to its radiance, with a soft transition
// between diffuse surfaces and the brighter reflections and lamp cores.
fn scatter(c:vec3f)->vec3f{
  let energy=max(c.g,max(c.r,c.b));
  return c*(.19+.81*energy/(energy+.146));
}

@fragment fn up(v:FullVertex)->@location(0) vec4f{
  let dim=vec2f(textureDimensions(src));
  let local=scatter(textureSampleLevel(src,linearClamp,v.uv,0).rgb);
  let field=v.uv-.5;
  // Off-axis highlights develop a slight outward tail (coma). Defocus the
  // longer wavelengths towards the edge of the protective window.
  let at=v.uv-field*(2.08*dot(field,field))/dim;
  var spread=tent(at,soft,1.26);
  if(dim.x*3.<F.size.x && F.tuning.w>0.){
    // Fine lateral scratches scatter the hottest sources preferentially.
    // Reuse small pyramid levels so the streak has a continuous falloff.
    let axis=vec2f(2.14,-.121)/dim;
    let halo=scatter(textureSampleLevel(src,linearClamp,v.uv+axis,0).rgb)+
      scatter(textureSampleLevel(src,linearClamp,v.uv-axis,0).rgb);
    spread+=.089*halo*smoothstep(.194,1.43,max(halo.r,max(halo.g,halo.b)));
  }
  return vec4f(mix(local,spread*vec3f(1.011,.997,.986),.752),1.);
}
