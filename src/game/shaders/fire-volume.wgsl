// The volume is fixed to the burning debris. Advect its detail upward at
// different rates and integrate hot filaments and denser soot front to back.
@group(1) @binding(2) var field3D:texture_3d<f32>;
@group(1) @binding(3) var clouds:sampler;
fn eddies(p:vec3f)->vec4f {
  return textureSampleLevel(field3D,clouds,p/64.,0.)-.5;
}
fn fireRay(source:vec4f,point:vec3f,pixel:vec2f,wind:f32,flux:f32)->vec4f{
  let radius=source.w;
  let dir=normalize(point-F.eye.xyz);
  let o=(F.eye.xyz-source.xyz)/radius;
  let t=-dot(o,dir);
  let disc=.862*.862-dot(o,o)+t*t;
  if(disc<=0.){return vec4f(0);}
  let start=max(t-sqrt(disc),.02);
  let end=min(t+sqrt(disc),length(point-F.eye.xyz)/radius);
  if(start>=end){return vec4f(0);}
  let time=F.eye.w*.969+source.z;
  let count=select(12,21,F.lamp.w>.86);
  let step=(end-start)/f32(count);
  let offset=ign(pixel+F.screen.z*F.screen.y);
  let advance=vec3f(.183,-1.47,-.124)*time;
  var result=vec3f(0.);
  var opacity=0.;
  for(var i=0;i<count;i++){
    let p=o+dir*(start+step*(f32(i)+offset));
    let y=p.y+.393;
    if(y<-.027||y>1.17){continue;}
    let v=vec3f(p.x-.114*y,p.y,p.z+(.05-.52*wind*y)*y);
    let wave=eddies(v*vec3f(3.43,2.13,3.54)+advance);
    let skew=wave.xyz*(.058+y*.44);
    let g=v+skew;
    let side=sin(time*2.7+source.x)*y*.122;
    let r=length(g.xz*vec2f(.938,1.173));
    let right=length(g.xz-vec2f(.246+side,.07));
    let left=length(g.xz-vec2f(-.262+side,-.11));
    let h=eddies(g*vec3f(6.7,3.4,6.7)+advance*2.9);
    let k=eddies((g+h.yzw*.05)*vec3f(14.8,8.35,14.4)+advance*5.7);
    let detailed=eddies(g*vec3f(44.,23.,44.)+advance*14.14+h.xyz*2.4);
    let turbulence=wave.w*.193+h.w*.298+k.x*.168+detailed.y*.058;
    let burn=smoothstep(-.021,.067,y)*(1.-smoothstep(.95,1.17,y));
    let column=max(.297-r-y*.424,.196-min(right,left)-y*.249);
    let front=column+turbulence-.091;
    let mass=smoothstep(.0,.043,front)*burn;
    let shell=exp(-square((front-.041)*18.))*1.81;
    let hot=sat(.97-.889*y+h.x*.47+k.z*.25-.716*r);
    let blackbody=vec3f(.971+.54*hot,.053+.704*hot*hot,.002+.219*pow(hot,4.));
    let fire=blackbody*mass*(.31+.46*shell+hot*hot*hot*4.12);
    let ash=smoothstep(-.09,.17,front+.129*y)*y*burn;
    let density=1.-exp(-step*(mass*3.803+ash*1.72));
    result+=(1.-opacity)*density*(fire+vec3f(.042,.028,.023)*ash);
    opacity+=(1.-opacity)*density;
    if(opacity>.994){break;}
  }
  return vec4f(result*flux,opacity);
}
