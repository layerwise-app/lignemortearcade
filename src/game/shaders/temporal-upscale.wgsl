@group(1) @binding(0) var frame:texture_2d<f32>;
@group(1) @binding(1) var history:texture_2d<f32>;
@group(1) @binding(2) var depthTex:texture_depth_2d;
@group(1) @binding(3) var normalTex:texture_2d<u32>;
@group(1) @binding(4) var motionTex:texture_2d<u32>;

// Keep colour neighbours close in a bounded YCoCg domain. A bright spark
// should neither leave a luminous tail nor desaturate a nearby red signal.
fn shrink(rgb:vec3f)->vec3f {
  let y=dot(rgb,vec3f(.25,.5,.25));
  return vec3f(y,.5*(rgb.r-rgb.b),rgb.g-y)/(1.25+y);
}
fn expandColor(c:vec3f)->vec3f {
  let a=c.x-c.z;
  return clamp(vec3f(a+c.y,c.x+c.z,a-c.y)*(1.25/max(.003,1.-c.x)),vec3f(0.),vec3f(80.));
}

// Pair the two positive lobes of a Catmull-Rom kernel in hardware, retain
// negative lobes along the axes and renormalise the missing outer corners.
// Read distance from the central footprint only, avoiding negative depths.
fn reconstruct(uv:vec2f,size:vec2f)->vec4f {
  let tex=uv*size;
  let m=floor(tex-.5)+.5;
  let f=tex-m;
  let a=f*(-.5+f*(1.-.5*f));
  let b=1.+f*f*(1.5*f-2.5);
  let c=f*(.5+f*(2.-1.5*f));
  let d=f*f*.5*(f-1.);
  let k=b+c;
  let xy=(m+c/k)/size;
  let lo=(m-1.)/size;
  let hi=(m+2.)/size;
  let center=textureSampleLevel(history,linearClamp,xy,0.);
  let x=textureSampleLevel(history,linearClamp,vec2f(lo.x,xy.y),0.).rgb*a.x+
        textureSampleLevel(history,linearClamp,vec2f(hi.x,xy.y),0.).rgb*d.x;
  let y=textureSampleLevel(history,linearClamp,vec2f(xy.x,lo.y),0.).rgb*a.y+
        textureSampleLevel(history,linearClamp,vec2f(xy.x,hi.y),0.).rgb*d.y;
  let rgb=(x*k.y+y*k.x+center.rgb*k.x*k.y)/(k.x+k.y-k.x*k.y);
  return vec4f(max(vec3f(0.),rgb),center.a);
}

// Intersect the line from this frame to the previous estimate with a
// variance box. Keeping a common interpolation factor preserves hue.
fn limitHistory(old:vec3f,low:vec3f,high:vec3f)->vec3f{
  let center=(high+low)*.5;
  let d=old-center;
  let scaled=abs(d)/max((high-low)*.5,vec3f(.00001));
  return center+d/max(1.,max(scaled.x,max(scaled.y,scaled.z)));
}

@fragment fn temporal(v:FullVertex)->@location(0) vec4f {
  let size=vec2f(textureDimensions(history));
  // Integrate in output space. Each source sample is at an actual jittered
  // location on the lower resolution lattice, even during a camera pan.
  let at=clamp(v.uv+F.subpixel.xy,.5*F.size.zw,vec2f(1.)-.5*F.size.zw);
  let pixel=vec2i(at*F.size.xy);
  let fraction=at*F.size.xy-vec2f(pixel)-.5;
  let seed=textureLoad(frame,pixel,0);
  let depth=readZ(depthTex,pixel);
  let hand=depth>1.;
  let id=textureLoad(normalTex,pixel,0).x;
  let rigid=rigidGroup(id);
  var sum=vec3f(0.);
  var squareSum=vec3f(0.);
  var low=vec3f(1e6);
  var high=vec3f(-1e6);
  var resolve=vec3f(0.);
  var weight=0.;
  // A small radial reconstruction filter with negative side lobes. Retain
  // the range of the actual footprint separately to bound overshoot.
  for(var y=-1;y<2;y++){
    for(var x=-1;x<2;x++){
      let offset=vec2i(x,y);
      let q=clamp(pixel+offset,vec2i(0),vec2i(F.size.xy)-1);
      let texel=textureLoad(frame,q,0);
      let c=shrink(texel.rgb);
      low=min(low,c);
      high=max(high,c);
      sum+=c;
      squareSum+=c*c;
      let d=vec2f(offset)-fraction;
      let r=min(2.,dot(d,d));
      let w=(1.5625*square(.4*r-1.)-.5625)*square(.5*r-1.);
      resolve+=c*w;
      weight+=w;
    }
  }
  let rawNow=resolve/max(.001,weight);
  let mean=sum/9.;
  // Recover texture contrast inside the sampled footprint. A narrow
  // ceiling wire spanning otherwise bright sky is already at an extremum.
  let edgeStrength=1.-.83*smoothstep(.08,.33,high.x-low.x);
  let now=clamp(rawNow+.436*edgeStrength*(rawNow-mean),low,high);
  let current=vec4f(expandColor(now),seed.a);
  if(F.screen.x<.5||F.screen.y<.5){return current;}

  var uv=vec2f(0.);
  var expected=seed.a;
  var keep=.923;
  let tagged=textureLoad(motionTex,pixel,0).x;
  if(isMoving(id)&&hasMotion(tagged)){
    if(hand&&F.previousEye.w==0.){return current;}
    uv=v.uv+pixelVelocity(tagged)*F.size.zw;
    keep=select(.773,.816,hand);
  }else if(hand){
    if(F.previousEye.w==0.){return current;}
    let q=F.handInverse*vec4f(fromUV(at),depth-1.,1.);
    let gun=q.xyz/q.w;
    let clip=F.previousGun*vec4f(gun,1.);
    if(clip.w<.007){return current;}
    uv=toUV(clip)-F.subpixel.zw;
    expected*=clamp(clip.w/max(.01,-gun.z),.56,1.81);
    keep=mix(.53,.744,F.effects.w);
  }else{
    var p=position(at,depth);
    if(rigid!=0u){
      if(F.travel.z<.5){return current;}
      let car=u32(clamp(round((p.z-F.train.y)/15.36)+1.,0.,2.));
      let leaf=select(select(0.,-1.,rigid==2u),1.,rigid==3u);
      p+=vec3f(F.suspension[car].xy,F.travel.x+F.travel.y*leaf);
      keep=.793;
    }else if(isMoving(id)){
      // New arrivals and changing vertex streams have no previous pose.
      keep=.29;
    }
    let prev=F.prev*vec4f(p,1.);
    if(prev.w<=.026){return current;}
    uv=toUV(prev)-F.subpixel.zw;
    expected=length(p-F.previousEye.xyz);
  }
  if(any(abs(uv-.5)>=vec2f(.5))){return current;}
  let old=reconstruct(uv,size);
  let error=abs(old.a-expected)/(.002+expected);
  let speed=length((uv-v.uv)*size);
  let motion=smoothstep(.35,11.,speed);
  let sigma=sqrt(max(vec3f(0.),squareSum/9.-mean*mean));
  let radius=(2.08-.96*motion)*sigma+vec3f(.0021,.0013,.0013);
  let raw=shrink(old.rgb);
  let span=(high-low)*(.095-.069*motion);
  let previous=limitHistory(raw,max(low-span,mean-radius),min(high+span,mean+radius));
  let change=abs(raw-previous);
  let reject=smoothstep(.012,.099,change.x+.46*(change.y+change.z));
  // The jitter samples both sides of thin wires and perforated fences.
  // On stationary architecture a depth jump is usually subpixel coverage.
  // Keep the clipped colour estimate until this surface or the camera moves.
  let fixed=!hand && rigid==0u && !isMoving(id);
  let still=select(0.,.89*(1.-smoothstep(.05,1.3,speed)),fixed);
  let coverage=sat(dot(fraction,fraction)*3.1);
  keep=mix(keep-.058,min(.94,keep+.09),coverage);
  keep*=1.-(1.-still)*smoothstep(.014,.085,error);
  keep*=1.-(.88-.62*still)*reject;
  keep*=1.-.284*motion;
  keep*=1.-.762*smoothstep(.028,.39,F.travel.w);
  let c=mix(now,previous,sat(keep));
  return vec4f(expandColor(c),seed.a);
}
