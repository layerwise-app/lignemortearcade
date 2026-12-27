@group(1) @binding(0) var depthTex:texture_depth_2d;
@group(1) @binding(1) var paintTex:texture_2d<f32>;
@group(1) @binding(2) var normalTex:texture_2d<u32>;
@group(1) @binding(3) var scene:texture_2d<f32>;
@group(1) @binding(4) var mist:texture_3d<f32>;
@group(1) @binding(5) var depthAO:texture_2d<f32>;
@group(1) @binding(7) var reflectedWorld:texture_2d<f32>;
@group(1) @binding(8) var glint:texture_2d<f32>;
// Quadratic B-spline reconstruction of the low-rate glossy field. Keep
// depth discontinuities and weight bright outliers in compressed space so
// a single fluorescent tube never resolves into a grid of luminous squares.
fn readWorld(uv:vec2f,dist:f32,rough:f32,n:vec3f,V:vec3f)->vec4f{
  let size=vec2f(textureDimensions(reflectedWorld));
  let q=uv*size-.5;
  let first=round(q)-1.;
  let footprint=.058+dist*.036;
  if(F.lamp.w<.86&&(dist>10.||rough>.235)){
    // Only broad lobes use the single filtered sample. Reject depths
    // between different surfaces, then fall back to the room capture.
    let hit=textureSampleLevel(reflectedWorld,linearClamp,uv,0);
    return vec4f(hit.rgb,1.-smoothstep(.2,1.,abs(hit.w-dist)/footprint));
  }
  var sum=vec3f(0.);
  var weight=0.;
  var total=0.;
  let k=.37+rough*2.33;
  // Signed distance to a tube pair and its first spatial moments.
  var line=vec4f(0.);
  for(var i=0u;i<9u;i++){
    let pixel=first+vec2f(f32(i%3u),f32(i/3u));
    let at=vec2i(clamp(pixel,vec2f(0.),size-1.));
    let t=textureLoad(reflectedWorld,at,0);
    // A negative tag borrows alpha only where glint already has depth.
    var depth=t.w;
    if(t.w<0.){depth=textureLoad(glint,at,0).w;}
    let d=abs(q-pixel);
    let c=select(.5*(1.5-d)*(1.5-d),.75-d*d,d<vec2f(.5));
    let a=1.-smoothstep(.132,1.,abs(depth-dist)/footprint);
    let w=select(0.,c.x*c.y*a,depth>.04);
    if(t.w<0.){
      let phase=-8.-t.w;
      line+=vec4f(phase,1.,phase*(pixel-q))*w;
    }
    let s=w/(1.+k*lum(t.rgb));
    weight+=w;
    total+=s;
    sum+=t.rgb*s;
  }
  // A quadratic B-spline has variance 1/4. Its first moments recover
  // the projected spacing and direction of the tubes without more taps.
  if(line.y>.58&&rough<.136){
    let centre=line.x/line.y;
    let gradient=4.*line.zw/line.y;
    // Linearise the reflection about level water. Project the angular
    // shift of the full-resolution normal back onto the tube spacing.
    let slope=vec3f(n.x,0.,n.z);
    let waveV=2.*(vec3f(0.,dot(V,slope),0.)-V.y*slope);
    let e=F.vp*vec4f(waveV,0.);
    let screenShift=(e.xy-fromUV(uv)*e.w)*size*vec2f(.5,-.5)/max(.01,dot(V,F.front.xyz));
    let wave=.42*dot(gradient,screenShift)*(1.-smoothstep(.006,.019,length(n.xz)))*step(.994,n.y);
    let x=abs(centre+clamp(wave,-.42,.42));
    // Restore the dark centre only where the depth support, brightness
    // and projected scale agree. Else leave the integrated lobe alone.
    let aperture=1.-smoothstep(.125,.947,abs(x-1.));
    let rate=length(gradient);
    let scale=smoothstep(.54,.91,rate)*(1.-smoothstep(2.18,3.03,rate));
    let accept=.89*smoothstep(.58,.942,line.y)*scale*(1.-smoothstep(.085,.136,rough))*
      smoothstep(.017,.113,lum(sum)/max(.0001,total));
    sum*=mix(1.,.044+1.48*aperture,accept);
  }
  return vec4f(sum/max(.0001,total),smoothstep(.07,.82,weight));
}
fn reflection(p:vec3f,n:vec3f,R:vec3f,rough:f32,rnd:f32,dist:f32)->vec4f{
  let reflected=F.vp*vec4f(R,0);
  let origin=F.vp*vec4f(p+n*min(.032,.009+dist*.0023),1);
  let pool=p.y<-.97&&p.y> -1.16&&rough<.121&&n.y>.97;
  let endDist=select(min(31.,max(2.6,dist*4.6)),34.,pool);
  var last=.018;
  var t=.083+.041*rnd;
  var hit=vec2f(0);
  var trust=0.;
  let steps=select(select(15,19,F.lamp.w>.7),select(25,31,F.lamp.w>.96),F.lamp.w>.86);
  let increment=select(select(1.47,1.328,steps==19),select(1.233,1.181,steps==31),steps>19);
  let viewSlope=abs(reflected.w);
  var candidates=0;
  for(var i=0;i<steps;i++){
    let q=origin+reflected*t;
    let st=toUV(q);
    if(outOfScreen(st)||q.w<.026||t>endDist){break;}
    let z=readZ(depthTex,vec2i(st*F.size.xy));
    if(z<=1. && z>q.z/q.w) {
      // Linear distance along the view axis. The reciprocal is affine in z.
      let depth=viewDistance(z);
      // Coarse intervals may cross thin objects. Search only if the
      // separation could have been traversed by the ray's last stride.
      let stride=t-last;
      if(q.w-depth<.082+stride*(1.12+viewSlope)&&t>.073){
        var hi=t;
        var lo=last;
        for(var j=0;j<5;j++){
          let mid=(hi+lo)*.5;
          let m=origin+reflected*mid;
          let a=toUV(m);
          let tap=readZ(depthTex,vec2i(a*F.size.xy));
          if(tap>m.z/m.w && tap<=1.){hi=mid;}else{lo=mid;}
        }
        // A silhouette crossing can converge on a point metres
        // behind the foreground. Reject the discontinuity using the
        // refined depth, and keep looking for a real background hit.
        let exact=origin+reflected*hi;
        hit=toUV(exact);
        let at=vec2i(hit*F.size.xy);
        let sceneZ=readZ(depthTex,at);
        let N=surfaceNormal(textureLoad(normalTex,at,0).x);
        let facing=-dot(R,N.xyz);
        let error=abs(exact.w-viewDistance(sceneZ));
        let margin=.024+stride*.064+exact.w*F.size.w*4.5;
        let edge=abs(hit-.5)*2.;
        trust=(1.-smoothstep(.768,.998,max(edge.x,edge.y)))*smoothstep(.013,.24,facing);
        trust*=1.-smoothstep(margin*.32,margin,error);
        trust*=1.-smoothstep(endDist*.53,endDist,hi);
        if(sceneZ<=1.&&trust>.025){t=hi;break;}
        trust=0.;
        candidates++;
        if(candidates>=2){break;}
      }
    }
    last=t;
    t=t*increment+.041;
  }
  if(trust<=.001){return vec4f(0);}
  // A fixed symmetric roughness footprint avoids glitter when temporal
  // smoothing is disabled. A wider lobe samples more of the reflected scene.
  let cone=rough*rough*.069*min(1.,t/dist);
  let c=textureSampleLevel(scene,linearClamp,hit,0).rgb;
  if(cone*F.size.y<.53){return vec4f(c,trust);}
  // Project the specular cone into the view plane. A grazing reflection
  // has an elliptical footprint, elongated along the reflected ray.
  let center=origin+reflected*t;
  let direction=reflected.xy*center.w-center.xy*reflected.w;
  let axis=direction*inverseSqrt(max(1.e-6,dot(direction,direction)))*vec2f(1.,-1.);
  let span=cone*vec2f(F.size.y*F.size.z,1.);
  let u=span*axis*(1.31-.53*abs(dot(R,n)));
  let v=span*vec2f(-axis.y,axis.x)*.684;
  let band=textureSampleLevel(scene,linearClamp,hit+u,0).rgb+textureSampleLevel(scene,linearClamp,hit-u,0).rgb+
       textureSampleLevel(scene,linearClamp,hit+v,0).rgb+textureSampleLevel(scene,linearClamp,hit-v,0).rgb;
  return vec4f(mix(c,band*.25,.692*smoothstep(.53,1.31,cone*F.size.y)),trust);
}
fn outOfScreen(p:vec2f)->bool{return any(abs(p-.5)>vec2f(.4999));}
// Integrate a short-lived volume around a struck distress signal. Truncate
// the march at the opaque surface so limbs and scraps can pass through it.
fn signalNoise(p:vec3f)->f32 {
  let a=floor(p.z);
  let u=fract(p.z);
  let q=p.xy+a*vec2f(31,71);
  return mix(noise(q),noise(q+vec2f(31,71)),u*u*(3.-2.*u));
}
fn burningSignal(ray:vec3f,far:f32,background:vec3f,jitter:f32)->vec3f {
  let time=F.burst.w;
  let swell=1.-exp(-time*12.);
  let radius=.35+swell*.82+time*.38;
  let center=F.burst.xyz+vec3f(.17*time,.36*swell+.96*time,.08*time);
  let d=F.eye.xyz-center;
  let b=-dot(ray,d);
  let discriminant=b*b-dot(d,d)+radius*radius;
  if(discriminant<=0.){return background;}
  let near=max(b-sqrt(discriminant),0.);
  let end=min(b+sqrt(discriminant),far);
  if(near>=end){return background;}
  let step=(end-near)/14.;
  var light=vec3f(0.);
  var trans=1.;
  let cool=exp(-time*7.37);
  for(var i=0u;i<14u;i++){
    let q=(d+ray*(near+(f32(i)+jitter)*step))/radius;
    let v=q*vec3f(2.94,2.1,2.94)+vec3f(-.47,-1.46,.253)*time;
    let bulk=signalNoise(v);
    let boil=signalNoise(v.yzx*2.08+bulk*2.+time);
    let fold=signalNoise(v.zxy*5.7+boil*1.52);
    let cloud=bulk*.54+boil*.28+fold*.18;
    let field=.65-length(q)+(cloud-.5)*1.48;
    let density=smoothstep(.0,.346,field)*(1.-smoothstep(.76,1.,length(q)));
    let alpha=1.-exp(-density*step*4.74*(1.-smoothstep(.32,1.56,time)));
    let heat=cool*(.32+1.12*field+.91*boil);
    let ember=vec3f(1.,.049+.451*heat,.003+.108*heat*heat)*heat*6.38;
    let ash=vec3f(.064,.061,.057)*(.22+.68*bulk+.5*q.y);
    light+=trans*alpha*max(ash+ember,vec3f(0));
    trans*=1.-alpha;
  }
  return light+background*trans;
}
@fragment fn composite(v:FullVertex)->@location(0) vec4f {
  let uv=v.uv;
  let pixel=vec2i(v.pixel.xy);
  let z=readZ(depthTex,pixel);
  let hand=z>1.;
  let base=textureLoad(paintTex,pixel,0);
  let p=select(position(uv,z),handPos(uv,z),hand);
  let toCamera=F.eye.xyz-p;
  let dist=length(toCamera);
  var color=textureLoad(scene,pixel,0).rgb;
  var atmosphere=vec4f(0,0,0,1);
  var occlusion=0.;
  var total=0.;
  let size=vec2f(textureDimensions(depthAO));
  let baseCoord=floor(uv*size-.5);
  for(var i=0u;i<4u;i++){
    let q=baseCoord+vec2f(f32(i&1u),f32(i>>1u));
    let coords=vec2i(clamp(q,vec2f(0),size-1.));
    let t=textureLoad(depthAO,coords,0).xy;
    let w=1.-abs(q+.5-uv*size);
    let delta=abs(t.x-dist);
    let b=(w.x*w.y+.003)/(.03+delta*delta*select(2.,785.,hand));
    occlusion+=b*t.y;
    total+=b;
  }
  occlusion/=total;
  if(z>.00001 && base.a<.792 && F.tuning.z>0. && dist<39.){
    let V=toCamera/dist;
    let bits=textureLoad(normalTex,pixel,0).x;
    let normal=surfaceNormal(bits);
    let nv=max(.0,dot(normal,V));
    let f0=mix(vec3f(.052),base.rgb,surfaceMetal(bits));
    let fresnel=mix(f0,max(vec3f(1.-base.a),f0),pow5(1.-nv));
    let spec=reflect(-V,normal);
    var image=vec3f(0);
    if(F.optics.z>0.){image=min(vec3f(7.),specularField(p,spec,base.a))*F.optics.z*1.72;}
    if(F.paths.x>.5&&base.a<.418&&!hand&&dist<23.){
      let world=readWorld(uv,dist,base.a,normal,-V);
      let confidence=world.a*(1.-smoothstep(.105,.418,base.a))*(1.-smoothstep(14.,23.,dist));
      image=mix(image,world.rgb,confidence*.824);
    }
    let limit=mix(.286,.383,smoothstep(.71,.93,F.lamp.w));
    if(base.a<limit&&!hand){
      let jitter=select(.5,ign(v.pixel.xy+F.screen.z),F.screen.y>0.);
      let R=reflection(p,normal,spec,base.a,jitter,dist);
      image=mix(image,min(vec3f(12),R.rgb),R.w*(1.-smoothstep(.162,limit,base.a)));
    }
    // The full-resolution buffer precedes particles. These volumes are
    // integrated on the secondary path even if the opaque surface behind
    // them was found on screen. Reject taps that cross the puddle lip.
    if(F.paths.x>.5&&!hand&&base.a<.32&&dist<22.){
      let heat=textureSampleLevel(glint,linearClamp,uv,0.);
      let margin=.13+dist*.041;
      let accept=1.-smoothstep(.24,1.,abs(heat.a-dist)/margin);
      let fade=(1.-smoothstep(.133,.32,base.a))*(1.-smoothstep(13.,22.,dist));
      image+=heat.rgb*accept*fade;
    }
    let factor=select(1.,.876,hand)*smoothstep(0.,.137,nv);
    let alpha=(1.-smoothstep(.35,.789,base.a))*F.tuning.z;
    color+=image*fresnel*alpha*factor;
  }
  if(F.time.w!=0.){return vec4f(textureLoad(scene,pixel,0).rgb,dist);}
  if(!hand&&F.tuning.x>0.){
    let rayY=-toCamera.y/dist;
    let outside=select(62.,max(.01,(9.48-F.eye.y)/max(.001,rayY)),z<.00001&&rayY>.1);
    let air=min(dist,outside);
    let slices=f32(textureDimensions(mist).z);
    let index=sqrt(sat(air/62.))*(slices-1.);
    atmosphere=textureSampleLevel(mist,linearClamp,vec3f(uv,(index+.5)/slices),0.);
  }
  var fogged=atmosphere.rgb+atmosphere.w*color*clamp(occlusion,.13,1.);
  if(!hand&&F.burst.w>=0.){
    fogged=burningSignal(-toCamera/dist,dist,fogged,ign(v.pixel.xy));
  }
  return vec4f(max(fogged,vec3f(0)),dist);
}
