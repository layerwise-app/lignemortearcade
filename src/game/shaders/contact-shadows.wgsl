// The caster buffer starts with ContactGrid. The second half is immutable.
// Tracing in car coordinates means the doors can slide and the train can
// move without any refit, remeshing or per-frame ray structure upload.
struct RayBone { base:vec4f, axis:vec4f }
struct Mobile {
  bounds:array<vec4f,64>,cells:array<vec2u,1344>,local:array<vec2u,1344>,
  limbs:array<RayBone,768>,stock:array<vec4u>
}
@group(3) @binding(8) var<storage,read> mobile:Mobile;

fn castTree(tree:u32,o:vec3f,d:vec3f,prior:Intersection)->Intersection{
  let desc=mobile.stock[tree];
  var best=prior;
  let inv=1./select(d,vec3f(.0000001),abs(d)<vec3f(.0000001));
  let scale=vec3f(1024.,1024.,256.);
  let origin=o*scale+32768.;
  let idir=inv/scale;
  var k=0u;
  while(k<desc.y){
    let node=mobile.stock[desc.x+k];
    k++;
    if(node.w<0x80000000u){
      let a=(vec3f(node.xyz&vec3u(65535u))-origin)*idir;
      let b=(vec3f(node.xyz>>vec3u(16u))-origin)*idir;
      let lo=min(a,b);
      let hi=max(a,b);
      let miss=min(min(hi.x,hi.y),min(hi.z,best.t))<max(max(lo.x,lo.y),max(lo.z,.026));
      k=select(k,node.w,miss);
      continue;
    }
    let ids=vec4u(node.w&0x7fffffffu,node.xyz);
    for(var j=0u;j<4u;j++){
      let id=ids[j];
      if(id==0u){break;}
      let vertices=mobile.stock[desc.z+id/3u].xyz*2u+desc.w;
      let A=bitcast<vec3f>(mobile.stock[vertices.x].xyz);
      let AB=bitcast<vec3f>(mobile.stock[vertices.y].xyz)-A;
      let AC=bitcast<vec3f>(mobile.stock[vertices.z].xyz)-A;
      let p=cross(d,AC);
      let det=dot(AB,p);
      let delta=o-A;
      let q=cross(delta,AB);
      let recip=1./select(1.,det,abs(det)>1.e-10);
      let u=dot(delta,p)*recip;
      let v=dot(d,q)*recip;
      let t=dot(AC,q)*recip;
      if((abs(det)>1.e-10)&(u>=0.)&(v>=0.)&(u+v<=1.)&(t>.026)&(t<best.t)){
        best=Intersection(id|select(0u,0x80000000u,tree==4u),t,vec2f(u,v));
      }
    }
  }
  return best;
}
fn rollingHit(o:vec3f,d:vec3f,far:f32)->Intersection{
  var result=Intersection(0u,far,vec2f(0.));
  if(F.train.w<.001){return result;}
  let p=o-vec3f(F.train.x,.008,F.train.y);
  let inv=1./select(d,vec3f(.0000001),abs(d)<vec3f(.0000001));
  // The joint extends 547 mm beyond the pitch boundary at 7.68 m.
  let span=vec3f(1.556,2.06,8.24)*abs(inv);
  let speed=sat(F.crossing.y/28.);
  for(var i=0;i<3;i++){
    let local=p-vec3f(speed*.011*sin(F.time.x*12.+.3*f32(i)),speed*.009*cos(46.*F.time.x+2.*f32(i)),f32(i-1)*15.36);
    let at=(vec3f(0,.89,0)-local)*inv;
    let hi=at+span;
    let lo=at-span;
    if(min(min(hi.x,hi.y),min(hi.z,result.t))<max(max(lo.x,lo.y),max(lo.z,.026))){continue;}
    result=castTree(0u,local,d,result);
    let slide=vec3f(0.,0.,F.crossing.x*.682);
    result=castTree(1u,local+slide,d,result);
    result=castTree(2u,local-slide,d,result);
    if(i==2){result=castTree(3u,local-vec3f(0,0,7.386),d,result);}
    if(i==0){
      let flip=vec3f(-1,1,-1);
      result=castTree(4u,local*flip-vec3f(0,0,7.386),d*flip,result);
    }
    if(i<2){result=castTree(5u,local-vec3f(0,0,7.68),d,result);}
  }
  return result;
}
// Surface colour, material and UVs come from the three intersected
// vertices of the display mesh. Glazing is transparent to these rays.
fn rollingMaterial(hit:Intersection,d:vec3f,p:vec3f)->MaterialHit{
  let desc=mobile.stock[0];
  let index=(hit.face&0x7fffffffu)/3u;
  let v=mobile.stock[desc.z+index].xyz*2u+desc.w;
  let a=bitcast<vec3f>(mobile.stock[v.x].xyz);
  let b=bitcast<vec3f>(mobile.stock[v.y].xyz);
  let c=bitcast<vec3f>(mobile.stock[v.z].xyz);
  let na=normalize(cross(b-a,c-a));
  let n=select(na,na*vec3f(-1,1,-1),hit.face>=0x80000000u);
  let normal=select(-n,n,dot(n,d)<0.);
  let u=mobile.stock[v.x+1u];
  let v1=mobile.stock[v.y+1u];
  let v2=mobile.stock[v.z+1u];
  let id=u.z>>24u;
  let w=vec3f(1.-hit.uv.x-hit.uv.y,hit.uv);
  let tint=unpack4x8unorm(u.z).rgb*w.x+unpack4x8unorm(v1.z).rgb*w.y+unpack4x8unorm(v2.z).rgb*w.z;
  let uv=bitcast<vec2f>(u.xy)*w.x+bitcast<vec2f>(v1.xy)*w.y+bitcast<vec2f>(v2.xy)*w.z;
  let pane=abs(p.x-F.train.x)<1.19 && p.y>.037 && p.y<2.41;
  let car=clamp(round((p.z-F.train.y)/15.36),-1.,1.);
  let lamp=select(vec3f(.96,.61,.26),vec3f(.33,.58,.76),car==0.);
  let ceiling=sat(.47+p.y*.173);
  let internal=select(vec3f(.042,.054,.058),lamp*ceiling,pane);
  if(id>=230u){
    if(id==234u){return MaterialHit(normal,vec3f(1.,.891,.67),vec3f(0),16.*F.train.w);}
    if(id==235u||id==233u){return MaterialHit(normal,vec3f(1.,.063,.014),vec3f(0),5.1);}
    return MaterialHit(normal,tint*tint,internal,select(0.,.896,id==236u||id==231u));
  }
  let m=materials[id];
  let layer=i32(m.channels.x);
  var texel=vec3f(1.);
  if(m.channels.w>.5){
    texel=textureSampleLevel(pigment,linearWrap,uv,i32(m.channels.w)-1,4.1).rgb;
  }else if(m.channels.z>1500.){
    texel=textureSampleLevel(prints,linearWrap,uv,layer,3.3).rgb;
  }else if(m.channels.z>700.){
    texel=textureSampleLevel(color1k,linearWrap,uv,layer,3.8).rgb;
  }else if(layer>=0){
    texel=textureSampleLevel(color512,linearWrap,uv,layer,3.).rgb;
  }
  let albedo=m.base.rgb*tint*tint*texel;
  let light=select(0.,m.base.w,m.base.w>.01);
  return MaterialHit(normal,albedo,internal,light);
}

// Reuse the same limb segments as direct lighting, including the endpoints
// changed by a severed bone. Reflected shapes are most useful outside the
// screen where the finer depth march cannot reconstruct the actor.
fn boneMask(p:vec3f)->vec2u{
  let cell=min(vec2u(23,55),vec2u(max(vec2f(0.),floor((p.xz+vec2f(24,56))*.5))));
  return mobile.cells[cell.x+24u*cell.y];
}
struct FigureHit { t:f32, normal:vec3f, color:vec3f }
fn rayActors(o:vec3f,d:vec3f,limit:f32)->FigureHit{
  let far=min(limit,9.);
  var best=FigureHit(limit,vec3f(0),vec3f(0));
  var bits=boneMask(o);
  if(far>3.){bits|=boneMask(o+min(far,6.)*d);}
  while(any(bits!=vec2u(0))){
    let word=select(0u,1u,bits.x==0u);
    let mask=bits[word];
    bits[word]=mask&(mask-1u);
    let id=word*32u+firstTrailingBit(mask);
    let bound=mobile.bounds[id];
    let v=bound.xyz-o;
    let miss=v-d*clamp(dot(d,v),.038,min(best.t,far));
    if(dot(miss,miss)>square(bound.w+.046)){continue;}
    for(var j=0u;j<12u;j++){
      let limb=mobile.limbs[12u*id+j];
      let a=limb.base.xyz-o;
      let dir=limb.axis.xyz;
      let lenInv=limb.axis.w;
      let u=dot(d,dir);
      let c=dot(dir,a);
      let k=dot(a,d);
      let inv=1./max(.000001,1.-u*u*lenInv);
      let s=sat((u*k-c)*lenInv*inv);
      let axis=a+s*dir;
      let r=limb.base.w*1.043;
      let t=dot(axis,d);
      let offset=d*t-axis;
      let rr=r*r-dot(offset,offset);
      if(rr<0.||t<.047||t-r>=best.t){continue;}
      let surface=t-sqrt(rr);
      if(surface<.037||surface>=best.t||surface>far){continue;}
      let hit=d*surface;
      let closest=a+dir*sat(dot(dir,hit-a)*lenInv);
      let n=normalize(hit-closest);
      let shirt=select(vec3f(.067,.076,.07),vec3f(.23,.19,.143),(id&1u)==0u);
      let leg=j>=2u&&((j-2u)%5u)<3u;
      let skin=j==1u||j==6u||j==11u;
      let c0=select(select(shirt,vec3f(.034,.039,.042),leg),vec3f(.195,.094,.063),skin);
      best=FigureHit(surface,n,c0);
    }
  }
  return best;
}
