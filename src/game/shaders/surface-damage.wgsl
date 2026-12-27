// Damage is rasterised against the original receiver, before loose objects,
// characters and the live train. Preserve the receiver's irradiance, AO,
// occlusion depth and silhouette. All normals and base colours are relit.
@group(1) @binding(0) var cuts:texture_2d<f32>;
@group(1) @binding(1) var dried:texture_2d<f32>;
@group(1) @binding(2) var soles:texture_2d<f32>;
@group(1) @binding(3) var meniscus:texture_2d<f32>;
@group(1) @binding(4) var treads:texture_2d<f32>;

struct Scar {
  @builtin(position) clip:vec4f,
  @location(0) p:vec3f,
  @location(1) uv:vec2f,
  @location(2) @interpolate(flat) n:vec3f,
  @location(3) @interpolate(flat) code:u32
}

@vertex fn imprint(@location(0) p:vec3f,@location(1) uv:vec2f,
                   @location(2) normal:vec2f,@location(3) code:u32)->Scar {
  let n=unOct(normal);
  // A sub-millimetre separation compensates for tessellating a receiver
  // differently than the original surface. Nothing is written to depth.
  let clip=F.vp*vec4f(p+.00027*n,1.);
  return Scar(clip,p,uv,n,code);
}

const plate=vec2f(.25,.125);
const texel=plate/192.;
fn sheet(v:Scar)->vec2f {
  let skin=v.code>>24u;
  var row=v.code&7u;
  if(row<4u&&skin>0u){row=select(6u,7u,skin==3u||skin==5u);}
  let tile=vec2f(f32((v.code>>3u)&3u),f32(row));
  return (tile+v.uv*.5+.5)*plate;
}

@fragment fn powder(v:Scar)->GBuffer {
  if(dot(v.n,F.eye.xyz-v.p)<=0.){discard;}
  if((v.code&64u)!=0u){
    let ratio=f32(v.code>>8u)/32.;
    let wrap=max(0.,(abs(v.uv.y)-1.)*ratio+.73);
    let distance=dot(vec2f(v.uv.x,wrap),vec2f(v.uv.x,wrap));
    let shade=square(1.-smoothstep(.028,.89,distance));
    return GBuffer(vec4f(0.,0.,0.,shade*.758),0u,0u);
  }
  let mask=textureSample(cuts,linearClamp,sheet(v)).rgb;
  let dust=(v.code&32u)!=0u;
  let shade=select(vec3f(.0097,.0053,.0036),vec3f(.29,.232,.157),dust);
  // Fill the low-roughness film with porous ash while retaining the
  // normal and irradiance of the actual cracked or tiled substrate.
  let alpha=mask.b*select(.912,.81,dust);
  return GBuffer(vec4f(shade*(.22+mask.g),alpha),0u,0u);
}

// March the entrance cone only where a close, oblique view can resolve
// the bore. The height is a depth below the surface (not a raised patch).
fn recess(v:Scar,uv:vec2f,lod:f32,depth:f32)->vec2f {
  let E=F.eye.xyz-v.p;
  let d=length(E);
  let a=cross(dpdy(v.p),v.n);
  let b=cross(v.n,dpdx(v.p));
  let det=dot(a,dpdx(v.p));
  let face=dot(v.n,E);
  if(depth<.006||F.optics.x<.01||F.lamp.w<.7||lod>1.91||face>.996*d||abs(det)<1.e-10){return uv;}
  let slope=(dpdx(uv)*dot(a,E)+dpdy(uv)*dot(b,E))/(det*max(face,.32*d));
  let delta=slope*F.optics.x*.014*(1.-smoothstep(.88,1.91,lod));
  var step=0.;
  var previous=depth;
  for(var i=1u;i<=7u;i++){
    step+=1./7.;
    let difference=textureSampleLevel(cuts,linearClamp,uv-delta*step,lod).r-step;
    if(difference<=0.){
      step+=difference/(7.*max(.0001,previous-difference));
      break;
    }
    previous=difference;
  }
  return uv-delta*step;
}
@fragment fn spall(v:Scar)->GBuffer {
  if(dot(v.n,F.eye.xyz-v.p)<=0.){discard;}
  let kind=v.code&7u;
  if(kind==5u){
    let shape=(v.code>>5u)&3u;
    let age=max(0.,F.time.x-f32((v.code>>7u)&0xffffffu)/64.);
    if((v.code&0x80000000u)!=0u){
      let uv=sheet(v);
      let ribbon=textureSampleBias(cuts,linearClamp,uv,-.21);
      if(ribbon.b<.483){discard;}
      let dry=smoothstep(8.,34.,age*(1.36-.61*ribbon.r));
      let height=vec2f(
        textureSampleBias(cuts,linearClamp,uv+vec2f(texel.x,0.),-.21).r,
        textureSampleBias(cuts,linearClamp,uv+vec2f(0.,texel.y),-.21).r);
      let n=mappedNormal(v.n,v.p,uv,(ribbon.rr-height)*(.41-.27*dry));
      let base=mix(vec3f(.081,.005,.004),vec3f(.017,.0007,.0004),ribbon.r);
      let pigment=base*mix(1.,.51,dry)*(.69+.44*ribbon.g);
      let film=mix(.321-.126*ribbon.r,.677,dry);
      return GBuffer(vec4f(pigment,filteredRoughness(film,n)),packSurface(n,0.,false),0u);
    }
    let pool=shape==3u;
    let runoff=shape==1u;
    let t=sat(age/select(.075,select(.81,3.04,pool),pool||runoff));
    let burst=sat(age/.068);
    let scale=select(.47+.53*(1.-pow(1.-burst,3.)),.088+.912*sqrt(t*(2.-t)),pool);
    var local=v.uv/scale;
    // The lower edge runs down a wall for longer than the splash expands.
    if(runoff&&local.y<0.){local.y/=(1.-.51*square(1.-t));}
    if(dot(local,local)>.956){discard;}
    let cell=vec2f(f32((v.code>>3u)&3u),f32(shape));
    let uv=(cell+.5+vec2f(.49,-.49)*local)*.25;
    let mark=textureSampleBias(dried,linearClamp,uv,-.16);
    if(mark.a<.31){discard;}
    let surface=textureSampleBias(meniscus,linearClamp,uv,-.16).xy*2.-1.;
    let grit=hash(floor((v.p.xz+v.p.y)*268.));
    // The edge dries first. A large pool retains a dull wet centre.
    let solids=(1.-smoothstep(.21,.89,dot(local,local)))*mark.a;
    let rate=select(27.,91.,pool)*(.48+solids);
    let dry=smoothstep(.35,1.,age/rate);
    let tint=mix(vec3f(1.),vec3f(.592,.728,.448),dry);
    let hue=mark.rgb*tint*(.94+.08*grit);
    let n=mappedNormal(v.n,v.p,uv,surface*(.91-.63*dry));
    let gloss=mix(.242+.067*grit,.651+.103*grit,dry);
    return GBuffer(vec4f(hue,filteredRoughness(gloss,n)),packSurface(n,0.,false),0u);
  }
  if(kind>=6u){
    let wet=kind==7u;
    let age=max(0.,F.time.x-f32(v.code>>4u)*.25);
    let dry=select(smoothstep(8.,53.,age),smoothstep(4.,36.,age),wet);
    let mark=textureSampleBias(soles,linearClamp,v.uv,-.24);
    let breaks=hash(floor(v.p.xz*213.));
    let threshold=.34+dry*select(.2,.82,wet)*(.99+.4*breaks);
    if(mark.a<threshold){discard;}
    let surface=textureSampleBias(treads,linearClamp,v.uv,-.24).xy*2.-1.;
    let n=mappedNormal(v.n,v.p,v.uv,surface*(.91-.51*dry));
    let tint=select(vec3f(.61,.68,.481),vec3f(2.23,2.19,2.23),wet);
    let value=mix(mark.rgb,mark.rgb*tint,dry);
    let film=select(.223,.144,wet);
    let roughness=mix(film,.708,dry)+.079*(breaks-.5);
    return GBuffer(vec4f(value,roughness),packSurface(n,0.,false),0u);
  }
  let tile=kind==0u;
  let steel=kind==2u;
  let wood=kind==3u;
  let variety=f32((v.code>>8u)&255u)/255.;
  let wear=f32((v.code>>16u)&255u)/255.;
  let q=sheet(v);
  let dx=dpdx(v.uv)*96.;
  let dy=dpdy(v.uv)*96.;
  let lod=clamp(.5*log2(max(.001,min(dot(dx,dx),dot(dy,dy))))-.36,0.,4.);
  let sample=textureSampleLevel(cuts,linearClamp,q,lod).rgb;
  if(sample.b<.36){discard;}
  let point=recess(v,q,lod,sample.r);
  let mask=textureSampleLevel(cuts,linearClamp,point,lod).rgb;
  // Decouple the half-open crack from its eroded rim. Bright grains are
  // exposed ceramic or freshly stripped paint. The core is a light trap.
  let depth=mask.r;
  let light=mask.g;
  var albedo=mix(vec3f(.09,.068,.051),vec3f(.158,.136,.092),variety);
  var metal=0.;
  var rough=.89;
  var slope=1.18;
  let skin=v.code>>24u;
  if(skin>0u){
    // Fresh interior under torn bin lining, leather, tyres and footwear,
    // corrugated paperboard, injection-moulded ribs and sacks of cement.
    let strand=smoothstep(.39,.92,light);
    var hue=vec3f(.013,.026,.027);
    rough=.478;
    slope=.56;
    if(skin==2u){
      hue=vec3f(.196,.109,.053);
      rough=.83;
    }else if(skin==3u){
      hue=vec3f(.019,.019,.016);
      rough=.676;
      slope=.62;
    }else if(skin==4u){
      hue=vec3f(.418,.261,.123);
      rough=.94;
    }else if(skin==5u){
      hue=mix(vec3f(.029,.049,.043),vec3f(.319,.343,.281),strand);
      rough=.42;
      slope=.97;
    }else if(skin==6u){
      hue=vec3f(.293,.26,.206);
      rough=.927;
    }
    albedo=hue*(.76+.66*strand);
  }else if(tile){
    albedo=mix(vec3f(.104,.069,.041),vec3f(.309,.26,.198),smoothstep(.74,.984,light));
    rough=mix(.81,.334,smoothstep(.71,.95,light));
  }else if(wood){
    albedo=mix(vec3f(.186,.073,.028),vec3f(.386,.182,.056),variety);
    rough=.791;
    slope=.86;
  }else if(steel){
    albedo=mix(vec3f(.063,.032,.011),vec3f(.286,.247,.199),smoothstep(.53,.97,light));
    metal=.74*smoothstep(.04,.66,light);
    rough=.76-.37*light;
    slope=.93;
  }
  let occlusion=(1.-smoothstep(.16,.88,depth))*(1.-wear*.139);
  albedo=albedo*(.53+.48*light)*light*occlusion+vec3f(.001,.0007,.0005);
  if(skin==0u){metal=mix(metal,.92,smoothstep(.22,.62,depth));}
  rough=mix(rough,.94,smoothstep(.31,.59,depth));
  let offset=texel*exp2(lod);
  let u=vec2f(offset.x,0.);
  let b=vec2f(0.,offset.y);
  // Central differences give both sides of a lifted flake an independent
  // highlight. Fall back to the receiver normal outside the useful mip.
  var n=v.n;
  if(lod<3.51){
    let h=vec2f(
      textureSampleLevel(cuts,linearClamp,point+u,lod).r-textureSampleLevel(cuts,linearClamp,point-u,lod).r,
      textureSampleLevel(cuts,linearClamp,point+b,lod).r-textureSampleLevel(cuts,linearClamp,point-b,lod).r);
    let xy=h*(slope*3.1*exp2(-lod*.64));
    let limited=xy*inverseSqrt(1.+dot(xy,xy));
    n=mappedNormal(v.n,v.p,v.uv,limited);
  }
  return GBuffer(vec4f(albedo,filteredRoughness(rough,n)),packSurface(n,metal,false),0u);
}
