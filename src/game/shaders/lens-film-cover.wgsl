@group(1) @binding(0) var film:texture_2d<f32>;
@group(1) @binding(1) var glow:texture_2d<f32>;
@group(1) @binding(2) var<storage,read> meter:array<f32>;
struct Shutter { bounds:vec4f, travel:vec4f, readout:vec4f }
@group(1) @binding(3) var<uniform> shutter:Shutter;
@group(1) @binding(4) var coatingId:texture_2d<u32>;
@group(1) @binding(5) var dustMap:texture_2d<f32>;
// Scan from top to bottom around the nominal pose at the centre row.
// Rotate each rectilinear ray to its sampling instant. The first-order
// cross product is sufficient at this readout angle. No history sampling.
fn scan(uv:vec2f,row:f32,aspect:f32)->vec2f{
  let motion=shutter.readout;
  if(motion.w<=0.){return uv;}
  let slope=vec2f(aspect,-1.)*motion.w;
  let ray=vec3f((2.*uv-1.)*slope,-1.);
  let delta=cross(motion.xyz,ray)*(row-.5);
  let offset=(delta.xy+ray.xy*delta.z)*.5/(slope*(1.-delta.z));
  // Ease the scan only where a fast turn runs out of lens overscan.
  let edge=smoothstep(vec2f(0.),abs(offset)*2.7+.001,.5-abs(uv-.5));
  return uv+offset*edge;
}
fn brassAt(uv:vec2f)->bool{
  let id=textureLoad(coatingId,vec2i(uv*F.size.xy),0).x;
  return (id&0x03ffffffu)==(30u<<21u);
}
// Only integrate through the few pixels crossed by a flying casing.
// Foreground hands, the reticle, close cover and lettering remain crisp.
fn shutterSample(uv:vec2f,scene:vec3f,depth:f32)->vec3f{
  let b=shutter.bounds;
  let m=shutter.travel;
  if(b.w==0.||m.w==0.||any(abs(uv-b.xy)>vec2f(b.z,m.z))){return scene;}
  let inside=brassAt(uv);
  if(!inside&&depth<b.w-.018){return scene;}
  let delta=m.xy*clamp(F.rush.w,0.,1.)*.5*m.w;
  var sum=vec3f(0.);
  var weight=0.;
  let jitter=ign(uv*F.size.xy)-.5;
  for(var i=-8;i<=8;i++){
    let q=(f32(i)+jitter*.72)*.125;
    let tap=uv+delta*q;
    let w=1.-q*q*.42;
    let hit=brassAt(tap);
    var c=scene;
    if(inside||hit){
      c=textureSampleLevel(film,linearClamp,tap,0).rgb;
    }
    sum+=w*c;
    weight+=w;
  }
  return mix(scene,sum/weight,.864);
}
fn transfer(c:vec3f)->vec3f{
  let a=max(vec3f(0),c);
  return select(1.055*pow(a,vec3f(.4166667))-.055,12.92*a,a<vec3f(.0031308));
}
// A soft shoulder preserves the amber work lights and the highlights on the
// carriage. Above paper white, an extended-range surface keeps more latitude.
fn grade(c:vec3f)->vec3f {
  let base=max(vec3f(0),c-.00117);
  let l=lum(base);
  let cold=vec3f(.787,1.017,1.104);
  let warm=vec3f(1.065,1.017,.926);
  let balance=mix(cold,warm,smoothstep(.04,.96,l));
  let exposed=mix(vec3f(l),base,.885)*balance;
  let filmLight=exposed*(1.+.096*smoothstep(.055,.267,l));
  // A slower, per-channel shoulder retains lettering in emissive signs
  // and separates the hot lamp filament from its halo on an SDR target.
  let tail=max(vec3f(0.),filmLight-.947);
  let c1=select(filmLight-tail+tail*inverseSqrt(1.+.896*tail),filmLight,F.lens.w>.5);
  let shoulder=(c1*(2.368*c1+.034))/(c1*(2.338*c1+.72)+.141);
  let contrast=F.optics.w;
  let print=mix(vec3f(.18),shoulder,contrast);
  let lift=vec3f(.00086,.0016,.00216);
  let paper=lift+print;
  if(F.lens.w>.5){
    let high=.472*log2(1.+base)*smoothstep(vec3f(.413),vec3f(1.87),base);
    return max(vec3f(0),paper+high);
  }
  return clamp(paper,vec3f(.00041),vec3f(1));
}
fn stains(metric:vec2f,scene:vec3f)->vec3f{
  var color=scene;
  for(var i=0u;i<3u;i++){
    let stain=F.stains[i];
    let age=F.time.x-stain.y;
    if(stain.z<.02||age>4.5||age<0.){continue;}
    let dir=vec2f(sin(stain.x),-cos(stain.x));
    let drift=vec2f(0.,age*age*.0038);
    let tangent=vec2f(dir.y,-dir.x);
    let at=normalize(dir)*mix(.44,.67,abs(dir.x))+drift;
    let location=metric-at;
    let uv=vec2f(dot(location,dir),dot(location,tangent));
    if(abs(uv.y)>.62||uv.x<-.39){continue;}
    let seed=stain.w;
    let cloud=noise(uv*vec2f(11.,16.)+seed);
    let dry=noise(uv*vec2f(28.,38.)-seed);
    let spots=dirt((metric-drift)*vec2f(24.,30.)+seed);
    let grit=dirt(metric*vec2f(49.,55.)-seed);
    let stainEdge=length(uv*vec2f(.89,1.47))-.32*cloud-.107*dry;
    let smear=(1.-smoothstep(.028,.089,stainEdge))*(.428+.467*dry);
    let sprinkle=(spots*.924+grit*.84)*(1.-smoothstep(.17,.61,length(uv)));
    let coverage=sat(smear+sprinkle)*(1.-smoothstep(.55,4.5,age))*stain.z;
    let glint=spots*dry*smoothstep(.41,.69,cloud);
    let pigment=vec3f(.191,.019,.012)*(.354+dry*.832)+glint*.376;
    color=mix(color,pigment+color*vec3f(.42,.063,.078),coverage);
  }
  return color;
}
fn dirt(p:vec2f)->f32{
  let cell=floor(p);
  let rad=hash(cell-2.741);
  if(rad<=.914){return 0.;}
  let uv=fract(p)-.5;
  let centered=uv-.55*(vec2f(hash(cell),hash(cell+7.13))-.5);
  let d=length(centered);
  return smoothstep(.914,.993,rad)*(1.-smoothstep(.0,.24,d))*smoothstep(.14,.213,d);
}
// Oil and stationary dust live on the cover, in physical output pixels.
// Unlike mist or blood they never move with the scene or the scan.
@fragment fn cover(v:FullVertex)->@location(0) vec2f{
  let p=v.uv*2.-1.;
  let aspect=F.extra.z/F.extra.w;
  let metric=p*vec2f(aspect,1.)*1.14735/sqrt(aspect*aspect+1.);
  let dirtUV=metric*27.654;
  let dust=dirt(dirtUV)+dirt(dirtUV*.479+3.)+dirt(dirtUV*2.503);
  let smear=noise(dirtUV*.273)*noise(dirtUV*vec2f(.79,4.031));
  return vec2f(dust/3.,smear);
}
@fragment fn lens(v:FullVertex)->@location(0) vec4f{
  let uv=v.uv;
  let p=uv*2.-1.;
  let aspect=F.size.x/F.size.y;
  let metric=p*vec2f(aspect,1.)*1.14735/sqrt(aspect*aspect+1.);
  let radius=dot(metric,metric);
  let r=sqrt(radius);
  let roll=F.lens.x*(1.-.4*F.effects.w);
  let distortion=1.+roll*(.099*radius+.023*radius*radius-.173);
  var at=scan(.5+.5*p*distortion,uv.y,aspect);
  for(var i=0u;i<2u;i++){
    let plume=F.fire[i];
    if(plume.w<=0.){break;}
    let q=(at-plume.xy)*vec2f(aspect,1.)/plume.w;
    let r2=dot(q*q,vec2f(4.09,1.67));
    if(r2>=1.){continue;}
    let z=textureSampleLevel(film,linearClamp,at,0).w;
    let visible=smoothstep(plume.z-.02,plume.z+.53,z)*(1.-smoothstep(12.,23.,plume.z));
    if(visible<=.001){continue;}
    let flow=q*vec2f(9.4,6.37)+vec2f(-.63,3.713)*F.eye.w;
    let offset=vec2f(noise(flow),noise(flow*1.713-4.9))-.5;
    let weight=visible*(1.-smoothstep(.0,1.,r2))*F.extra.y;
    at+=offset*weight*min(.0058,.023*plume.w)/vec2f(aspect,1.);
  }
  // A convex bead on the outside of the housing bends the scene before
  // sensor processing. It never distorts the score display or reticle.
  var water=0.;
  var shine=0.;
  if(F.health.z>.5){
    let face=(uv-.5)*vec2f(aspect,1.);
    for(var i=0u;i<u32(F.health.z);i++){
      let hit=F.drops[i];
      let q=(face-hit.xy)/hit.z;
      if(abs(q.x)>1.21||q.y>1.41||q.y< -2.57){continue;}
      let trail=smoothstep(.57,2.77,hit.w)*smoothstep(.007,.016,hit.z);
      let neck=mix(1.,.43,trail*smoothstep(.3,1.56,-q.y));
      let local=vec2f(q.x/neck+.087*sin(q.y*4.+hit.x*9.),q.y*select(.934,.893-trail*.423,q.y<0.));
      let r=length(local);
      let alpha=(1.-smoothstep(.758,1.142,r))*(1.-smoothstep(2.58,4.18,hit.w));
      let normal=local*.67;
      let rim=smoothstep(.44,1.23,r);
      let light=exp(-dot(normal+vec2f(.242,.384),normal+vec2f(.242,.384))*66.);
      let caustic=exp(-square((r-.738)*9.31))*smoothstep(-.032,.424,normal.y);
      let bend=normal*(.48+hit.z*23.)+vec2f(.0,.137);
      at-=bend*vec2f(1./aspect,1.)*hit.z*alpha*2.36;
      shine+=alpha*(light*.49+.149*caustic);
      water+=alpha*(.118+.521*rim);
    }
  }
  if(F.burst.w>=0.&&F.burst.w<.33&&F.extra.y>0.){
    let blast=F.vp*vec4f(F.burst.xyz,1.);
    if(blast.w>.1){
      let dir=(at-toUV(blast))*vec2f(aspect,1.);
      // The distance stored by resolve keeps the refractive wave off the player's hands.
      let z=textureSampleLevel(film,linearClamp,at,0).w;
      let radiusM=length(dir)*blast.w*1.35;
      let wave=exp(-square((radiusM-21.*F.burst.w)*4.7));
      let fade=smoothstep(blast.w-1.,blast.w,z)*(1.-smoothstep(.07,.33,F.burst.w));
      at+=wave*fade*dir/max(.023,length(dir))/vec2f(aspect,1.)*.005*F.extra.y;
    }
  }
  if(any(abs(at-.5)>vec2f(.5))){return vec4f(.001,.001,.001,1);}
  let shift=p*radius*F.extra.x*(.00127+F.extra.y*(.0032*F.effects.x+F.effects.z*.00268));
  let center=textureSampleLevel(film,linearClamp,at,0);
  let red=textureSampleLevel(film,linearClamp,at+shift,0).r;
  let blue=textureSampleLevel(film,linearClamp,at-shift,0).b;
  var c=vec3f(red,center.g,blue);
  let filmSize=vec2f(textureDimensions(film));
  let d=1./filmSize;
  let a=textureSampleLevel(film,linearClamp,at+vec2f(d.x,0),0).rgb;
  let b=textureSampleLevel(film,linearClamp,at-vec2f(d.x,0),0).rgb;
  let f=textureSampleLevel(film,linearClamp,at+vec2f(0,d.y),0).rgb;
  let g=textureSampleLevel(film,linearClamp,at-vec2f(0,d.y),0).rgb;
  // At integer sample centres the sensor has already recorded the exact
  // value. Correct more of the bilinear footprint near half-pixel offsets.
  // 0.5 * t * (1-t) times the second difference is the cubic correction
  // in each axis. Reuse the four neighbouring samples for the sharpening.
  let phase=fract(at*filmSize-.5);
  let scale=filmSize.x/F.extra.z;
  let strength=.36+.64*smoothstep(1.,1.16,scale)*(1.-smoothstep(1.165,1.52,scale));
  let weight=mix(vec2f(1.),.19+3.8*phase*(1.-phase),strength);
  // Work in compressed luma so that one welding arc cannot dictate
  // the reconstruction kernel for every neighbouring dark fragment.
  let l=vec4f(lum(a),lum(b),lum(f),lum(g));
  let tone=l/(l+.174);
  let mid=lum(center.rgb)/(.174+lum(center.rgb));
  let lo=min(mid,min(min(tone.x,tone.y),min(tone.z,tone.w)));
  let hi=max(mid,max(max(tone.x,tone.y),max(tone.z,tone.w)));
  let edge=smoothstep(.15,.55,hi-lo);
  var filtered=center.rgb;
  if(scale>1.075){
    // Integrate over an output pixel when supersampling. Rotate the
    // taps to cover the diagonals of cables as well as horizontal rails.
    let u=vec2f(.291,.136)*scale*d;
    let v2=vec2f(-.136,.291)*scale*d;
    let sum=textureSampleLevel(film,linearClamp,at+u,0).rgb+
       textureSampleLevel(film,linearClamp,at-u,0).rgb+
       textureSampleLevel(film,linearClamp,at+v2,0).rgb+
       textureSampleLevel(film,linearClamp,at-v2,0).rgb;
    let footprint=smoothstep(1.075,1.72,scale);
    filtered=mix(filtered,sum*.25,.15+.49*footprint+.34*edge);
  }else if(edge>.003&&F.lamp.w>.75&&F.screen.y==0.){
    // Resolve stair steps along the contour without softening the
    // cross-edge gradient. The tap bounds also protect the optic dot.
    let grad=vec2f(tone.x-tone.y,tone.z-tone.w);
    let tangent=vec2f(grad.y,-grad.x)*inverseSqrt(.003+dot(grad,grad));
    let offset=tangent*d*.811;
    let pair=(textureSampleLevel(film,linearClamp,at+offset,0).rgb+
      textureSampleLevel(film,linearClamp,at-offset,0).rgb)*.5;
    let delta=pair-center.rgb;
    let limit=(.024+.67*lum(center.rgb))/(.0001+abs(lum(delta)));
    filtered+=delta*min(.678,limit)*edge;
  }
  c=filtered+(c-center.rgb)*(1.-edge*.51);
  let detail=((2.*filtered-a-b)*weight.x+(2.*filtered-f-g)*weight.y)*.25;
  let recovery=select(1.,1.24+.18*sat(1.-F.size.x/filmSize.x),F.screen.y>.5);
  let correction=detail*recovery*F.screen.w*min(1.2,1.12*scale)*(1.-.84*edge);
  let amount=min(1.,.51*(.014+lum(center.rgb))/(.001+abs(lum(correction))));
  c=max(c+correction*amount,vec3f(0.));
  if(shutter.bounds.w>0.){c=shutterSample(at,c,center.a);}
  let bloom=textureSampleLevel(glow,linearClamp,at,0).rgb;
  let deposits=textureLoad(dustMap,vec2i(v.pixel.xy),0).xy;
  let dust=deposits.x*3.;
  let smear=deposits.y;
  if(F.tuning.w>0.){
    // Light scattered in the cover is strongest near a bright source.
    // The dimmer outer skirt picks up a little red through the glass.
    let veil=bloom*(.116+.044*smear+.66*dust);
    let rim=lum(bloom)/(.047+lum(c)+lum(bloom));
    c+=veil*(1.+rim*vec3f(.113,.012,-.048))*F.tuning.w;
    // Two faint out-of-focus internal reflections. Anti-reflection
    // coatings favour opposite bands. Neither sits on the sight axis.
    let left=textureSampleLevel(glow,linearClamp,vec2f(.496,.491)-p*.363,0).rgb;
    let right=textureSampleLevel(glow,linearClamp,vec2f(.513,.512)+p*.164,0).rgb;
    let ghost=left*vec3f(.59,.93,1.13)+right*vec3f(1.07,.75,.49);
    let reflectivity=(.0028+.022*dust)*smoothstep(.056,.373,r);
    c+=ghost*reflectivity*F.tuning.w*smoothstep(.073,.33,lum(ghost));
  }
  if(F.health.y>.5&&(F.rush.y>.009||F.health.w>.009)){
    // Moisture fogs up from the edge of the protective cover. Aiming
    // keeps the optical centre clear even in a ruptured water main.
    let outside=smoothstep(.34,1.04,r);
    let oxide=F.health.w*outside;
    let grains=noise(metric*713.+vec2f(.17,.62));
    let dirtPatch=oxide*sat((noise(metric*11.17)-.48)*1.6+smear*.68);
    let condensation=F.rush.y*outside*sat(.41+noise(metric*7.21)*.58-smear*.7);
    let crystals=dirt(metric*69.49);
    c*=1.-.231*dirtPatch*(grains+.36);
    c+=dirtPatch*vec3f(.028,.02,.014)*(.51+grains);
    c+=condensation*(vec3f(.0082,.014,.019)+bloom*(.63+crystals*2.5)+max(0.,grains-.76)*vec3f(.118,.15,.164));
  }
  let vignette=1.-F.time.z*.58*smoothstep(.072,1.287,r);
  c=c*(1.-sat(water))+vec3f(.866,.946,1.)*shine*min(1.13,.124+.33*lum(bloom)+.47*lum(c));
  let white=1.+vec3f(meter[4],meter[5],meter[6])*(1.-F.key.z);
  c*=meter[0]*F.lens.z*vignette*white;
  if(F.time.w!=0.){return vec4f(transfer(center.rgb),1);}
  var s=transfer(grade(c));
  // Keep the Overdrive cue in display space. Analogue gain in the tunnels
  // used to amplify this pulse into a sheet of green over the darks.
  if(F.rush.x>0.){
    let pulse=F.rush.z*F.rush.w;
    let rim=smoothstep(.48-.12*pulse,1.05,r);
    let drive=F.rush.x*rim*(.71+.20*smear+.09*dust);
    let tint=vec3f(.092,.341,.231);
    let strength=(.235+.48*pulse+.039*sin(F.time.x*6.28)*F.rush.w);
    s+=drive*strength*tint*(1.-sat(lum(s)));
  }
  if(F.lens.y>0.){
    // Photon noise rolls off near saturation. Gain lifts read noise and
    // faint, spatially fixed colour variation in the unlit corners.
    let seed=floor(F.eye.w*56.);
    let random=hash(v.pixel.xy+seed*1.71)+hash(v.pixel.yx*1.847+seed)-1.;
    let shadow=1.-sat(lum(s));
    let gain=smoothstep(1.47,4.52,meter[0]);
    let read=hash(v.pixel.xy+.349)-.5;
    let chroma=hash(floor(v.pixel.xy*.5)+seed*.173)-.5;
    let amplitude=.009+shadow*(.022+.013*gain);
    let pattern=read*.009+chroma*vec3f(.016,-.006,.013);
    s+=F.lens.y*(random*amplitude+pattern*gain*shadow*shadow);
  }
  if(F.health.y>.5){
    let pulse=square(sat(cos(F.time.x*10.381)));
    let shock=(1.-smoothstep(.0,.43,F.health.x));
    let bleed=shock*smoothstep(.32,.888,r);
    s=mix(s,vec3f(lum(s)),shock*.372);
    s*=1.-bleed*(.297+.25*pulse);
    s=stains(metric,s);
  }
  let damage=F.effects.x;
  if(damage>.001){
    let accent=dot(normalize(metric+vec2f(.0001)),vec2f(sin(F.effects.y),-cos(F.effects.y)));
    let wounds=smoothstep(.22,.96,r+smear*.43)*damage*(.317+.679*sat(accent));
    s=mix(s,vec3f(.388,.024,.016),wounds);
  }
  let q=abs(p)-vec2f(1.-.093/aspect,.907);
  let corner=length(max(q*vec2f(aspect,1.),vec2f(0)))+min(max(q.x*aspect,q.y),0.);
  let mask=1.-roll*smoothstep(.086,.121,corner);
  return vec4f(max(vec3f(.002),s*mask*(1.-F.time.y)),1);
}
