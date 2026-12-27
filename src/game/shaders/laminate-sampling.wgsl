@group(2) @binding(1) var laminate:texture_2d<f32>;
@group(2) @binding(2) var<storage,read> strikes:array<vec4f>;

// A fragment can look through several panes. Only visit the two-metre
// section containing this point on the fixed wreck or rolling carriage.
fn splits(delta:vec2f,seed:f32,extent:f32,aa:f32)->vec3f {
  let phase=6.283185*seed;
  let c=cos(phase);
  let s=sin(phase);
  let local=mat2x2f(c,s,-s,c)*delta/extent;
  let index=u32(seed*23.)&3u;
  let tile=vec2f(f32(index&1u),f32(index>>1u));
  let uv=(tile+local*.5+.5)*.5;
  let lod=clamp(log2(max(.01,aa*168./extent))-.26,0.,4.);
  let mask=textureSampleLevel(laminate,linearClamp,uv,lod).rgb;
  return mask*(1.-smoothstep(.81,.985,length(local)));
}

// RG packs bright fissures and occluding seams separately. Blue is the
// cloudy band of glass fines still held in the plastic interlayer.
fn puncture(p:vec3f,face:vec3f,aa:f32,uv:vec2f,paneY:f32)->vec3f {
  if(strikes[0].z<.5){return vec3f(0.);}
  let zone=clamp(i32(floor(p.z*.5))+32,0,63);
  let group=vec2u(strikes[zone].xy);
  let T=normalize(vec3f(-face.z,0.,face.x));
  let B=cross(face,T);
  let a=cross(dpdy(p),face);
  let b=cross(face,dpdx(p));
  let det=dot(a,dpdx(p));
  let du=dpdx(uv);
  let dv=dpdy(uv);
  var cuts=vec3f(0.);
  for(var i=group.x;i<group.x+group.y;i++){
    let hit=strikes[i];
    let offset=p-hit.xyz;
    let r2=dot(offset,offset);
    let moving=hit.w<0.;
    let reach=select(min(.88,.279+hit.w*1.94),.141-hit.w*1.24,moving);
    if(r2>square(reach)||abs(dot(face,offset))>select(.051,.019,moving)){continue;}
    // The opposing pair of sliding windows share one geometric plane.
    // Back-project the hit into this pane's own UVs to reject a different
    // leaf, a neighbouring bay or the far side of the ventilation strip.
    if(moving&&abs(det)>1.e-12){
      let local=uv-(du*dot(offset,a)+dv*dot(offset,b))/det;
      if(any(abs(local-.5)>vec2f(.502))){continue;}
      if(abs(face.x)>.84&&abs(p.x-F.train.x)>1.254&&
          (paneY-1.68)*(paneY-offset.y-1.68)<0.){continue;}
    }
    let v=vec2f(dot(offset,T),dot(offset,B));
    let radius=select(hit.w,.026+.139*smoothstep(.15,.51,-hit.w),moving);
    let dist=sqrt(r2);
    let rimScale=select(.16,.39,moving)*min(.135,radius);
    if(dist<radius-rimScale){discard;}
    // The impact's random key is unaffected by moving doors or suspension.
    let key=select(hash(hit.xy+hit.z*4.73),fract(-hit.w*1000.),moving);
    let phi=atan2(v.y+.000001,v.x);
    // Straight cleavage planes alternate with isolated missing teeth.
    let phiCell=(phi+PI)*4.615+key*41.;
    let first=hash(vec2f(floor(phiCell),key));
    let end=hash(vec2f(floor(phiCell)+1.,key));
    let tooth=mix(first,end,fract(phiCell));
    let grain=noise(v*278.);
    let lip=dist-radius+(.5-tooth)*rimScale*1.76+(.5-grain)*.006;
    if(lip<0.){discard;}
    let bevel=1.-smoothstep(.0007,.0039+aa,lip);
    let powder=(1.-smoothstep(.0022,.03+aa,lip))*smoothstep(.23,.94,grain);
    let web=splits(v,key,reach,aa);
    let rim=vec3f(bevel*(.34+grain*.92),bevel,powder);
    cuts=max(cuts,max(web,rim));
  }
  return cuts;
}
fn glassTint(mask:vec3f,light:vec3f,incidence:f32)->vec4f {
  let fresh=mask.r+.16*mask.b;
  let frosted=max(.73*mask.g,mask.b);
  let sparkle=pow5(1.-incidence);
  let scattering=vec3f(.69,.909,.94)*light;
  let color=scattering*(fresh*(1.41+sparkle)+.11*frosted);
  return vec4f(color,sat(frosted*.93+fresh*.29));
}
