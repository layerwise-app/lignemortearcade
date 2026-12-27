// Composite windshields and sliding panes after lighting. This way the
// grime attenuates the transmitted image instead of being mistaken for
// pigment on the passenger behind the glass. Normals stay in coach space.
@group(1) @binding(0) var windowDepth:texture_depth_2d;
@group(1) @binding(4) var windowFog:texture_3d<f32>;
@group(2) @binding(3) var<storage,read> coachPoses:array<CarriagePose>;
@group(2) @binding(0) var film:texture_2d_array<f32>;
struct CarriagePose { matrix:mat4x4f, flags:vec4f }
struct Window {
  @builtin(position) clip:vec4f,
  @location(0) p:vec3f,
  @location(1) n:vec3f,
  @location(2) uv:vec2f,
  @location(3) plane:vec2f,
}
@vertex fn stockWindow(@location(0) p:vec3f,@location(1) n:vec2f,@location(2) uv:vec2f,
    @builtin(instance_index) index:u32)->Window {
  let world=coachPoses[index].matrix;
  let position=world*vec4f(p,1.);
  let sheet=(world*vec4f(unOct(n),0.)).xyz;
  return Window(F.vp*position,position.xyz,sheet,uv,vec2f(p.x+p.z,p.y));
}
@fragment fn movingTriplex(v:Window)->@location(0) vec4f {
  let pixel=vec2i(v.clip.xy);
  let back=readZ(windowDepth,pixel);
  if(back>v.clip.z){discard;}
  let ray=F.eye.xyz-v.p;
  let d=length(ray);
  let see=ray/d;
  let inside=1.-abs(v.uv-.5)*2.;
  let edge=1.-smoothstep(.004,.25,min(inside.x,inside.y));
  // Fine rivulets sit above the irregular dried residue in the seals.
  // Local coordinates keep both layers stuck to each leaf as it slides.
  let grime=textureSampleBias(film,linearWrap,v.plane*vec2f(.89,.38),2,-.26).rgb;
  let fleck=textureSampleBias(film,linearWrap,v.plane*vec2f(2.77,.16),1,-.28).rgb;
  let streak=smoothstep(.15,.43,fleck.g);
  let sheet=normalize(v.n);
  // At contact the film thins. Reuse the depth test above to measure
  // separation perpendicular to the glass, even when viewed obliquely.
  let gap=(v.clip.z-back)*F.inverse[2].w*viewDistance(back)*abs(dot(ray,sheet));
  let vent=abs(v.p.x-F.train.x)>1.254&&abs(v.plane.y-1.681)<.052;
  let live=F.service.z*max(0.,sheet.x)*(1.-smoothstep(3.,8.,d))*(1.-edge);
  let press=select(live*(1.-smoothstep(.013,.031,gap)),0.,vent);
  let mist=sat((.36-grime.g)*2.12+.128*streak)*(1.-.372*press);
  let face=select(-sheet,sheet,dot(see,sheet)>0.);
  let tangent=vec3f(-face.z,0.,face.x);
  let n=normalize(face+tangent*((fleck.r-.26)*.053+(grime.g-.22)*.032)+vec3f(0,(grime.b-.18)*.035,0.));
  let theta=sat(dot(n,see));
  let fresnel=(.042+.793*pow5(1.-theta))*(1.-.078*press);
  let reflected=reflect(-see,n);
  let rough=.074+.128*mist+.089*edge;
  let sky=min(vec3f(8.5),specularField(v.p,reflected,rough))*F.tuning.z;
  let soot=sat(.059+.202*mist+.184*edge+.053*streak)*(1.-.272*press);
  var alpha=soot+fresnel*(1.-soot);
  var color=fresnel*sky*mix(1.16,.65,soot) + vec3f(.041,.062,.065)*soot;
  let lamp=normalize(F.lamp.xyz-v.p);
  let direct=sat(dot(n,lamp));
  let torch=F.sun.w*smoothstep(.839,.989,dot(F.front.xyz,-lamp));
  let flash=F.flash.w*vec3f(5.2,2.4,.69);
  // A small torch reflector casts a compact highlight. The thin film
  // scatters the rest across the panel without masking the interior.
  let align=sat(dot(lamp,reflected));
  let sharp=pow(align,246.);
  let skirt=pow(align,46.);
  let spark=mix(.81*sharp+.065*skirt,.33*sharp+.159*skirt,mist);
  let excess=smoothstep(.57,.991,direct)*(1.-smoothstep(.77,2.1,d));
  let spill=(torch*(1.-.56*excess)*vec3f(.83,.945,1.08)+flash)*square(direct)/(.816+square(d));
  color+=spill*(.362*soot+spark*(1.-.23*press));
  let cuts=puncture(v.p-vec3f(0,0,F.train.y),sheet,length(fwidth(v.plane))*.51,v.uv,v.plane.y);
  let fracture=glassTint(cuts,vec3f(.151)+spill+min(vec3f(.53),sky*.38),theta);
  color+=fracture.rgb;
  alpha=max(alpha,fracture.a);
  if(F.tuning.x>0.){
    let uv=v.clip.xy/vec2f(textureDimensions(windowDepth));
    let slices=f32(textureDimensions(windowFog).z);
    let z=(sqrt(sat(d/62.))*(slices-1.)+.5)/slices;
    let air=textureSampleLevel(windowFog,linearClamp,vec3f(uv,z),0.);
    color=air.rgb*alpha+air.a*color;
  }
  return vec4f(color,sat(alpha));
}
