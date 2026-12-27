// The opaque scene is already lit and depth-tested. Pass through what is
// visible behind the sheet, add its view-dependent reflection and the light
// scattered inside the network of cracks before camera metering.
@group(1) @binding(0) var occluding:texture_depth_2d;
@group(2) @binding(0) var smear:texture_2d_array<f32>;
struct Sheet {
 @builtin(position) clip:vec4f,
 @location(0) p:vec3f,
 @location(1) n:vec3f,
 @location(2) uv:vec2f,
 @location(3) style:vec3f,
 @location(4) gi:vec3f
}
@vertex fn laminated(@location(0) p:vec3f,@location(1) n:vec2f,@location(2) uv:vec2f,
 @location(3) tint:vec4f,@location(5) gi:vec4f)->Sheet{
  return Sheet(F.vp*vec4f(p,1),p,unOct(n),uv,tint.rgb,gi.rgb);
}
@fragment fn triplex(t:Sheet)->@location(0) vec4f {
  if(readZ(occluding,vec2i(t.clip.xy))>t.clip.z){discard;}
  let view=F.eye.xyz-t.p;
  let d=length(view);
  let v=view/d;
  let p=t.uv;
  let key=t.style.b;
  let q=vec2f(p.x*.62,p.y*.46)+vec2f(key,.67*key);
  let rough=textureSampleBias(smear,linearWrap,q,2,-.57).rgb;
  let powder=textureSampleBias(smear,linearWrap,q*4.76+.15,1,-.27).rgb;
  let grit=sat(.97-lum(rough)*1.76);
  let grime=sat((.14+grit*.39+pow(lum(powder),1.6)*.46)*t.style.g);
  let drip=noise(q*vec2f(164,4.1));
  let aa=length(fwidth(p))*.51;
  let old=splits(p,key,.49,aa)*t.style.r;
  let cuts=max(old,puncture(t.p,t.n,aa,p,0.));
  let shake=vec3f(rough.rg-.23,rough.b-.245)*.042+vec3f((drip-.5)*.034,0,0);
  let normal=normalize(t.n*sign(dot(v,t.n))+shake);
  let r=reflect(-v,normal);
  let incidence=sat(dot(v,normal));
  let f=.058+.865*pow5(1.-incidence);
  let sky=specularField(t.p,r,.076+grime*.19)*F.tuning.z;
  let light=mix(.046,.33,lum(t.gi))*vec3f(.725,.847,.813);
  let L=normalize(t.p-F.lamp.xyz);
  let spot=F.sun.w*smoothstep(.808,.976,dot(F.front.xyz,L));
  let warm=vec3f(1,.697,.452)*F.flash.w;
  let spill=(vec3f(.8,.915,1.)*spot*1.65+warm*2.)/(.478+d*d);
  let glow=square(sat(dot(normal,-L)))*spill;
  let scatter=light+glow*.79+sky*.074;
  let wi=sat(.088+grime*.39+drip*.052);
  let soot=vec3f(.32,.454,.428)*wi;
  let edge=glassTint(cuts,scatter+.041,incidence);
  var color=sky*f*1.25+soot*scatter;
  color+=glow*pow(max(0.,dot(r,-L)),47.)*.43;
  color+=edge.rgb;
  return vec4f(color,sat(wi+f*(1.-wi)+edge.a));
}
