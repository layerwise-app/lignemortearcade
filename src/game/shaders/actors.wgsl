struct ObjectData {
 world:mat4x4f,
 color:vec4f,
 emission:vec4f,
 spec:vec4f,
 mode:vec4f,
}
@group(1) @binding(0) var<storage,read> props:array<ObjectData>;
@group(1) @binding(1) var<storage,read> bones:array<mat4x4f>;
struct Stamp {
  u:vec4f, v:vec4f, hit:vec4f,
}
@group(1) @binding(2) var<storage,read> stamps:array<Stamp>;
@group(1) @binding(3) var beads:texture_2d<f32>;
@group(1) @binding(4) var<storage,read> pastProps:array<ObjectData>;
@group(1) @binding(5) var<storage,read> pastBones:array<mat4x4f>;
@group(2) @binding(0) var albedoMap:texture_2d<f32>;
@group(2) @binding(1) var normalMap:texture_2d<f32>;
@group(2) @binding(2) var ormMap:texture_2d<f32>;
struct MeshVertex {
 @location(0) p:vec3f,
 @location(1) n:vec3f,
 @location(2) uv:vec2f,
 @location(3) bone:vec4u,
 @location(4) weight:vec4f,
 @location(5) color:vec4f,
 @builtin(instance_index) index:u32
}
struct ActorVertex {
 @builtin(position) clip:vec4f,
 @location(0) p:vec3f,
 @location(1) n:vec3f,
 @location(2) uv:vec2f,
 @location(3) @interpolate(flat) index:u32,
 @location(4) color:vec3f,
 @location(5) prior:vec4f,
}
fn transform(v:MeshVertex,data:ObjectData)->mat4x4f {
  if(data.mode.x<0.){return data.world;}
  let base=u32(data.mode.x);
  return bones[base+v.bone.x]*v.weight.x+bones[base+v.bone.y]*v.weight.y+
         bones[base+v.bone.z]*v.weight.z+bones[base+v.bone.w]*v.weight.w;
}
fn pose(v:MeshVertex)->ActorVertex {
  let data=props[v.index];
  let mat=transform(v,data);
  var p=mat*vec4f(v.p,1);
  var n=mat*vec4f(v.n,0);
  var clip=F.vp*p;
  if(data.mode.y>0.){
    clip=F.hand*p;
    p=F.camera*p;
    n=F.camera*n;
  }
  var pigment=v.color.rgb;
  if(data.emission.w>.0){
    // Indexed first-person parts use a material texture with no vertex tint.
    // Carry a projection coordinate through their existing RGB interpolant.
    pigment=select(v.p,v.weight.xyz,data.mode.x<0.&&v.weight.w>.5);
  }
  return ActorVertex(clip,p.xyz,normalize(n.xyz),v.uv,v.index,pigment,vec4f(0.));
}
@vertex fn actor(v:MeshVertex)->ActorVertex{return pose(v);}
@vertex fn actorMotion(v:MeshVertex)->ActorVertex{
  var current=pose(v);
  let link=props[v.index].color.w;
  if(link<=0.||F.screen.x==0.){return current;}
  let old=pastProps[u32(link)-1u];
  var mat=old.world;
  if(old.mode.x>=0.){
    let i=u32(old.mode.x);
    mat=pastBones[i+v.bone.x]*v.weight.x+pastBones[i+v.bone.y]*v.weight.y+
        pastBones[i+v.bone.z]*v.weight.z+pastBones[i+v.bone.w]*v.weight.w;
  }
  let p=mat*vec4f(v.p,1.);
  current.prior=select(F.prev*p,F.previousHand*p,old.mode.y>0.);
  return current;
}
@vertex fn actorTorch(v:MeshVertex)->@builtin(position) vec4f {
  return F.torchMatrix*transform(v,props[v.index])*vec4f(v.p,1);
}
@vertex fn actorRail(v:MeshVertex)->@builtin(position) vec4f {
  return F.headlamps*transform(v,props[v.index])*vec4f(v.p,1);
}
@vertex fn actorSun(v:MeshVertex)->@builtin(position) vec4f {
  return F.nearby*transform(v,props[v.index])*vec4f(v.p,1);
}
@vertex fn equipSun(v:MeshVertex)->@builtin(position) vec4f {
  return F.equipment*F.camera*transform(v,props[v.index])*vec4f(v.p,1);
}
@vertex fn equipKey(v:MeshVertex)->@builtin(position) vec4f {
  return F.secondary*F.camera*transform(v,props[v.index])*vec4f(v.p,1);
}
@fragment fn shadeActor(v:ActorVertex,@builtin(front_facing) front:bool)->GBuffer {
  let data=props[v.index];
  // mode.y distinguishes fabric from the other hand surfaces. Preserve
  // the near-eye stitch relief without sharpening distant moving actors.
  let cloth=data.mode.y>1.5;
  // The only nonmetallic skinned cutouts belong to the anatomy and loose
  // hair sheets. Their fibres occupy the top three quarters of the atlas.
  let skin=data.mode.w>0.;
  let features=data.mode.x>=0.&&data.mode.y==0.&&data.mode.z>0.&&data.spec.y==0.;
  let hair=features&&v.uv.y<.75;
  var near=0.;
  if(skin||features){
    let delta=F.eye.xyz-v.p;
    near=1.-smoothstep(.81,select(10.24,30.25,skin),dot(delta,delta));
  }
  var bias=select(0.,-.41,cloth);
  if(skin){bias=-.41*near;}
  if(hair){bias=.34*near;}
  let c=textureSampleBias(albedoMap,linearWrap,v.uv,bias);
  var base=c.rgb*data.color.rgb*select(v.color,vec3f(1.),data.emission.w>.0);
  let orm=textureSample(ormMap,linearWrap,v.uv);
  let n=textureSampleBias(normalMap,linearWrap,v.uv,bias).xy*2.-1.;
  var norm=mappedNormal(normalize(v.n),v.p,v.uv,n*data.spec.zw);
  var rough=clamp(orm.g*data.spec.x,.08,.995);
  var metal=min(.999,orm.b*data.spec.y);
  if(skin&&near>.001){
    // Lift small pigment variations relative to the surrounding skin.
    // Reserve tight highlights for saliva, damp lips and fresh injuries.
    let bed=textureSampleBias(albedoMap,linearWrap,v.uv,1.52).rgb;
    let contrast=clamp((c.rgb+.027)/(bed+.027)-1.,vec3f(-.48),vec3f(.43));
    base*=1.+near*(.497*contrast-.292*(1.-orm.r));
    let dry=smoothstep(.36,.65,rough);
    rough+=near*(.01+.117*dry)*(1.-smoothstep(.77,1.,rough));
  }else if(hair){
    // Cards share outward scalp normals. A flipped sliver should keep
    // the same light response as the rest of the lock.
    let sparse=1.-smoothstep(data.mode.z,.93,c.a);
    rough=max(rough,.87+.103*sparse);
    base=mix(base,vec3f(.043,.031,.024),sparse*.46);
    let stalk=mix(normalize(v.n),norm,.42);
    let ray=normalize(F.eye.xyz-v.p);
    norm=normalize(stalk+ray*near*(.115+.197*sparse));
  }else if(features){
    rough=max(rough,.274+.048*near);
  }
  if(data.emission.w>0.){
    let origin=vec4f(v.color,1.);
    let start=(u32(data.emission.w)-1u)*3u;
    let face=cross(dpdx(v.color),dpdy(v.color));
    let local=face*inverseSqrt(max(1.e-28,dot(face,face)));
    for(var i=0u;i<3u;i++){
      let record=stamps[start+i];
      let water=i==0u;
      let age=F.time.x-record.hit.x;
      let life=1.-smoothstep(select(15.,2.8,water),select(32.,7.,water),age);
      let power=record.hit.y*life;
      if(power<=.001){continue;}
      let st=vec2f(dot(origin,record.u),dot(origin,record.v));
      let sample=textureSampleBias(beads,linearWrap,st,-.25);
      let absorb=smoothstep(.43,.88,rough)*(1.-metal);
      let source=normalize(cross(record.u.xyz,record.v.xyz));
      let incidence=smoothstep(.068,.527,abs(dot(source,local)));
      let flood=sat(power*sample.a*(.67+.594*sample.b))*incidence;
      if(water){
        rough*=mix(1.,.817,life);
        base*=1.-life*(.075+.158*absorb);
      }else{
        let dry=smoothstep(1.7,17.,age);
        let red=mix(vec3f(.187,.0037,.0018),vec3f(.051,.002,.001),dry+.24*sample.b);
        let shade=mix(.47,1.,smoothstep(.0,.038,lum(base)));
        base=mix(base,red*shade*mix(1.,.645,absorb),flood);
        metal*=1.-flood;
      }
      let relief=(sample.rg*2.-1.)*mix(.84,.24,absorb)*flood;
      norm=mappedNormal(norm,v.p,st,relief);
      rough=mix(rough,.086+.24*absorb+.14*smoothstep(1.,13.,age),flood);
    }
  }
  if(cloth){
    // A grazing view sees the nap projecting above the darker weave.
    // Damp fabric and compressed pads lose most of this soft edge.
    let edge=1.-sat(abs(dot(norm,normalize(F.eye.xyz-v.p))));
    let nap=edge*edge*smoothstep(.512,.91,rough)*(1.-metal);
    base+=nap*(base*.18+vec3f(.0039,.0036,.0031));
    rough=mix(rough,min(.964,rough+.072),smoothstep(.481,.716,rough)*(1.-metal));
  }
  rough=min(filteredRoughness(rough,norm),.995);
  if(c.a<data.mode.z){discard;}
  // Sight rays passing through the clear aperture see the magnified world,
  // including infected. Keep the housing and everything in front of the
  // rear glass, including the projected reticle, at full hand detail.
  if(data.mode.w<0.){
    let lens=props[u32(-1.-data.mode.w)];
    let radius=.02644*lens.mode.z;
    let ray=(vec4f(v.p-F.camera[3].xyz,0.)*F.camera).xyz;
    let axis=lens.world[2].xyz;
    let center=lens.world[3].xyz;
    let d=dot(axis,ray);
    let plane=dot(axis,center);
    if(d<plane-.00005 && radius>0.){
      let off=ray*(plane/d)-center;
      if(dot(off,off)<radius*radius){discard;}
    }
  }
  var light=packLight(data.emission.rgb,orm.r,skin);
  // With zero emission the RGB mantissas stay zero at any exponent.
  // Mark the live actor separately from the train's emissive passengers.
  if((skin||features)&&all(data.emission.rgb==vec3f(0.))){light|=1u<<21u;}
  // Non-emissive shell casings carry a marker in their unused exponent.
  if(data.mode.y<0.){light|=30u<<21u;}
  if(v.prior.w>.007&&data.mode.y>=0.&&all(data.emission.rgb==vec3f(0.))){
    // Subtract both projection offsets before quantising. Still geometry
    // then has exactly zero velocity, independent of the sampling phase.
    let delta=(toUV(v.prior)-F.subpixel.zw+F.subpixel.xy)*F.size.xy-v.clip.xy;
    if(all(abs(delta)<vec2f(1023.))){light=motionLight(light,delta);}
  }
  return GBuffer(vec4f(base,rough),packSurface(select(-norm,norm,front||hair),metal,true),light);
}
@fragment fn coated(v:ActorVertex)->@location(0) vec4f{
  let data=props[v.index];
  let coating=data.color*textureSample(albedoMap,linearWrap,v.uv);
  if(data.mode.w>=0.){return coating;}
  // At an oblique angle the rubber cup occludes the image. A grazing
  // reflection travels across the coating as the eye finds the glass.
  let pupil=data.mode.z;
  let p=2.*v.uv-1.;
  let eye=normalize(data.world[3].xyz);
  let slide=vec2f(dot(eye,data.world[0].xyz),dot(eye,data.world[1].xyz));
  let r=length(p);
  let rim=smoothstep(.77,1.,r);
  let arc=1.-smoothstep(.013,.16,abs(length(p+slide*1.4+vec2f(.35,.87))-1.17));
  let reflected=vec3f(.008,.013,.021)+coating.rgb*(.12+arc*.28)
    +vec3f(.021,.046,.057)*arc+vec3f(.041,.017,.009)*smoothstep(.28,.92,p.y);
  let image=(1.-rim)*coating.rgb*.6+vec3f(.002,.004,.006)*rim;
  let alpha=max(.51*coating.a,.43*rim);
  return vec4f(mix(reflected,image,pupil),mix(.97,alpha,pupil));
}
