// Front-to-back radiance and transmittance in a frustum-aligned volume.
// Each invocation integrates one ray in quadratic depth slices. The resolve
// samples that integral at the exact opaque depth for each output pixel.
@group(2) @binding(0) var airField:texture_storage_3d<rgba16float,write>;

@group(2) @binding(1) var<uniform> breaches:array<vec4f,3>;

// Clip the integration ray against the three oblique columns through the
// broken street. Project both into the sky plane along the incoming light.
// The ellipses include the chipped rim. Actual shadows use the jagged mesh.
fn sunlightRange(start:vec2f,dir:vec2f,h:vec4f)->vec2f{
  let origin=(start-h.xy)*h.zw;
  let axis=dir*h.zw;
  let a=max(1e-10,dot(axis,axis));
  let b=dot(axis,origin);
  let disc=b*b-a*(dot(origin,origin)-1.);
  let r=sqrt(max(disc,0.));
  return select(vec2f(64,-1),vec2f(-b-r,-b+r)/a,disc>=0.);
}

fn gas(p:vec3f,along:f32)->vec3f{
  var signal=vec3f(0);
  for(var j=0u;j<2u;j++){
    let f=F.fuse[j];
    if(f.w>.001){
      let dir=f.xyz-p;
      let d2=dot(dir,dir);
      if(d2<83.){signal+=vec3f(3.71,.211,.047)*f.w/(.482+d2)*smoothstep(.19,.81,along)*(.10+.90*signalVisibility(i32(j),dir)*occludedAir(j,dir));}
    }
  }
  if(F.burst.w>=0.&&F.burst.w<.91){signal+=flareRadiance(p)*(.105+.515*signalVisibility(2,F.burst.xyz-p)*occludedAir(2u,F.burst.xyz-p));}
  return signal;
}
// The direct probe plane already includes static unscattered illumination.
// Apply the *difference* for moving casters and the forward-scattering
// peak, preserving multi-bounce fill in the penumbra.
fn suspended(p:vec3f,ray:vec3f,mid:f32,base:vec3f)->vec3f{
  if(mid>26.||F.vapor.y<.5){return base;}
  var delta=vec3f(0.);
  for(var j=4u;j<4u+u32(F.vapor.y);j++){
    let site=F.airLights[j];
    let d=site.source.xyz-p;
    let d2=dot(d,d);
    let radius2=square(site.source.w);
    if(d2>=radius2||d2<.0004){continue;}
    let gain=site.rgb.xyz*square(1.-d2/radius2)/(.29+d2);
    let axis=d*inverseSqrt(d2);
    let forward=pow5(sat(dot(axis,ray)));
    var clear=occludedAir(j,d);
    if(F.train.w>0.&&abs(p.z-F.train.y)<33.){clear*=railOcclusion(p,site.source.xyz);}
    if(clear>.984&&forward<.01){continue;}
    let shadow=visibility(oct(-axis),u32(site.rgb.w),sqrt(d2),site.source.w);
    delta+=shadow*gain*(.061*(clear-1.)+(.082*forward+.167*forward*forward*forward)*clear);
  }
  return max(base*.082,base+delta*(1.-smoothstep(20.,26.,mid)));
}
// Air and the hot core lean into the same train gust. Shear the noise
// with height so smoke curls above the fire instead of sliding on a plane.
fn soot(p:vec3f,t:f32)->f32{
  var density=0.;
  for(var k=0u;k<6u;k++){
    let site=F.hearths[k];
    let q=p-site.base.xyz;
    if(abs(q.z)>5.8||abs(q.x)>4.4||q.y<.13||q.y>6.8||site.base.w<.01){continue;}
    let h=q.y;
    let axis=q.xz-vec2f(.21+.175*sin(h*.86-t*.92),site.flame.y*.77-.073)*h;
    let r=.193*site.base.w+.241*h;
    let metric=dot(axis,axis)/square(r);
    if(metric>6.){continue;}
    let billow=noise(axis*1.72+vec2f(h*.481,h*1.13-t*1.17));
    let mass=smoothstep(.15,.83,h)*(1.-smoothstep(3.43,6.8,h));
    density+=mass*(.072+.209*billow)*exp(-.926*metric)*site.flame.x;
  }
  return density;
}
@compute @workgroup_size(8,8,1)
fn accumulate(@builtin(global_invocation_id) id:vec3u){
  let dim=textureDimensions(airField);
  if(any(id.xy>=dim.xy)){return;}
  let uv=(vec2f(id.xy)+.5)/vec2f(dim.xy);
  let ray=normalize(position(uv,.01)-F.eye.xyz);
  let slope=F.sun.xz/F.sun.y;
  let startAt=F.eye.xz+(9.1-F.eye.y)*slope;
  let axis=ray.xz-ray.y*slope;
  let one=sunlightRange(startAt,axis,breaches[0]);
  let two=sunlightRange(startAt,axis,breaches[1]);
  let three=sunlightRange(startAt,axis,breaches[2]);
  let entry=vec3f(one.x,two.x,three.x);
  let exit=vec3f(one.y,two.y,three.y);
  let facing=max(0.,dot(ray,F.sun.xyz));
  let phase=.078+.155*pow(facing,4.)+.907*pow(facing,14.);
  let sun=F.energy.rgb*phase*F.energy.w*outdoorTint(F.vapor.w);
  var trans=1.;
  var scatter=vec3f(0);
  let lampAxis=F.torchMatrix*vec4f(ray,0.);
  let torchOn=F.sun.w>.5&&length(lampAxis.xy)<.86*abs(lampAxis.w);
  let stride=62./square(f32(dim.z-1u));
  let start=ign(vec2f(id.xy)+F.screen.z*vec2f(5.71,1.81)*F.screen.y);
  let solar=select(select(2u,4u,facing>.64),select(3u,7u,facing>.64),F.lamp.w>.86);
  let raySun=F.sunMatrix*vec4f(ray,0.);
  let eyeSun=F.sunMatrix*vec4f(F.eye.xyz,1.);
  let rayLocal=F.nearby*vec4f(ray,0.);
  let eyeLocal=F.nearby*vec4f(F.eye.xyz,1.);
  let time=F.eye.w*.048;
  let lit=F.fuse[0].w>.001||F.fuse[1].w>.001||F.burst.w>=0.;
  textureStore(airField,id,vec4f(0,0,0,1));
  // Beyond the street or below the track bed the air integral is constant.
  let airEnd=min(62.,select(F.eye.y+1.68,9.6-F.eye.y,ray.y>0.)/max(1e-5,abs(ray.y)));
  var begin=0.;
  for(var i=1u;i<dim.z;i++){
    if(begin>airEnd){
      textureStore(airField,vec3u(id.xy,i),vec4f(scatter,trans));
      continue;
    }
    let end=square(f32(i))*stride;
    let ds=(end-begin)*.5;
    let mid=begin+ds;
    let p=F.eye.xyz+ray*mid;
    let probe=probeUV(p);
    let indirect=min(vec3f(.235,.331,.392),sampleField(probe,0.))*.44;
    let direct=suspended(p,ray,mid,min(vec3f(7.),sampleField(probe,4.))*.065);
    let smoke=noise(vec2f(p.x*.416+p.y*.435,p.z*.538)-time);
    var flash=vec3f(0.);
    if(F.flash.w>.001&&mid<13.){
      let offset=F.flash.xyz-p;
      flash=F.flash.w*vec3f(.818,.436,.152)*occludedAir(3u,offset)/(.678+dot(offset,offset));
    }
    let layer=mix(.503,1.19,smoothstep(1.724,4.67,p.y));
    var spray=0.;
    if(F.vapor.z>1.5&&mid<32.){spray+=soot(p,F.eye.w);}
    var local=vec3f(0.);
    if(F.train.w>0.){
      let dx=abs(p.x-F.train.x);
      let front=p.z-F.train.z;
      if(front<51.&&front>0.&&dx<13.){
        let shaft=frontRadiance(p);
        let forwardScatter=.042+.6*pow(sat(-ray.z),6.);
        if(shaft.r>0.){local+=shaft*forwardScatter*railVisibility(p);}
      }
      if(abs(p.z-F.train.y)<24.5&&dx<5.){
        let fringe=1.-smoothstep(2.1,4.84,dx);
        let floor=(1.-smoothstep(.113,1.7,p.y));
        let dust=noise(p.xz*1.71+vec2f(0,-F.train.y*.23));
        spray+=.081*fringe*floor*dust*sat(F.crossing.y*.1);
        local+=(coachHue(p.z)*(.345*F.crossing.x+.08)+vec3f(.94,.027,.009)*F.crossing.z)*
          fringe/(1.+square(panelLocal(p.z))+square(1.09-p.y));
        local+=vec3f(1.,2.67,4.1)*powerArc(p.z)*fringe;
      }
    }
    for(var k=0u;k<u32(F.transit.x);k++){
      let hazard=F.hazards[k];
      let d=hazard.center.xyz-p;
      if(dot(d,d)>44.){continue;}
      if(hazard.pressure.x==1.){
        let q=d+vec3f(0.,1.,0.);
        local+=conflagration(hazard)*.128/(1.36+dot(q,q));
        spray+=.049*hazard.pressure.z*smoke*smoothstep(.02,1.9,-d.y)*exp(-.42*dot(d.xz,d.xz));
      }else if(hazard.pressure.x==0.){
        spray+=.034*hazard.pressure.z*exp(-.56*dot(d,d));
      }else{
        local+=vec3f(.237,.638,.968)*hazard.pressure.z/(.66+dot(d,d));
      }
    }
    let medium=spray*F.tuning.x+(.0136+.0186*smoke+.006*exp(-abs(p.y)*1.46)+.0095*(1.-F.vapor.w)*smoothstep(2.4,6.4,p.y))*F.tuning.x*layer;
    let extinction=exp(-medium*ds);
    let ambient=vec3f(.0093,.0159,.0236);
    var fill=ambient+indirect+direct+flash+local;
    if(F.paths.y>.5 && mid<23.){fill+=.123*scattered(p,ray,true)*F.sky.w;}
    if(torchOn&&mid<37.4){
      let lobe=beam(p,false);
      if(lobe.b>.0002){fill+=lobe*torchVisibility(p)*.024*smoothstep(.33,1.49,mid);}
    }
    // Resolve narrow shadows crossed by the interval in projected space.
    // Increase quadrature towards the bright forward scattering peak.
    let sunStep=ds/f32(solar);
    let jitter=.5+.3*(fract(start+f32(i)*.618034)-.5);
    var rays=vec2f(0);
    let activeSun=any((entry<vec3f(end))&(exit>vec3f(begin)));
    let count=select(0u,solar*2u,activeSun);
    for(var k=0u;k<count;k++){
      let sampleT=begin+(f32(k)+jitter)*sunStep;
      if(!any((entry<vec3f(sampleT))&(exit>vec3f(sampleT)))){continue;}
      let c=eyeSun+raySun*sampleT;
      let uvSun=toUV(c);
      if(!outOfBounds(uvSun)){
        var access=textureSampleCompareLevel(shadowSun,compare,uvSun,c.z-.000052);
        if(access>.001){
          let local=eyeLocal+rayLocal*sampleT;
          let st=toUV(local);
          if(!outOfBounds(st)){
            let shadow=textureSampleCompareLevel(shadowActors,compare,st,local.z-.000178);
            let edge=smoothstep(.417,.50,max(abs(st.x-.5),abs(st.y-.5)));
            access*=mix(shadow,1.,edge);
          }
          if(k<solar){rays.x+=access;}else{rays.y+=access;}
        }
      }
    }
    let near=begin+.5*ds;
    let far=end-.5*ds;
    let a=F.eye.xyz+ray*near;
    let b=F.eye.xyz+ray*far;
    var sa=fill+sun*(rays.x/f32(solar));
    var sb=fill+sun*(rays.y/f32(solar));
    if(lit){sa+=gas(a,near);sb+=gas(b,far);}
    scatter+=(sa+sb*extinction)*((1.-extinction)*trans);
    trans*=extinction*extinction;
    begin=end;
    textureStore(airField,vec3u(id.xy,i),vec4f(scatter,trans));
  }
}
