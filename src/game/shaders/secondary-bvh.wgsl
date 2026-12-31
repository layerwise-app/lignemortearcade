// Secondary BVH with compact outward-rounded bounds. Leaf records contain
// up to four references into the main triangle buffer. Positions retain
// full precision and each barycentric hit still addresses its light chart.
struct Intersection { face:u32, t:f32, uv:vec2f }
struct MaterialHit { normal:vec3f, color:vec3f, baked:vec3f, glow:f32 }
@group(2) @binding(0) var<storage,read> xyz:array<vec4f>;
@group(2) @binding(1) var<storage,read> faces:array<u32>;
@group(2) @binding(2) var<storage,read> hierarchy:array<vec4u>;
@group(2) @binding(3) var<storage,read> attrs:array<u32>;

fn rayStation(o:vec3f,d:vec3f,far:f32)->Intersection{
  var hit=Intersection(0u,far,vec2f(0));
  let inv=1./select(d,vec3f(.0000001),abs(d)<vec3f(.0000001));
  let scale=vec3f(1024.,1024.,256.);
  let origin=o*scale+32768.;
  let idir=inv/scale;
  var k=0u;
  // The root escape is the end of the tree. A dense array of four
  // face references per leaf follows the last node.
  let limit=min(hierarchy[0].w,arrayLength(&hierarchy));
  while(k<limit){
    let node=hierarchy[k];
    k++;
    let leaf=node.w>=0x80000000u;
    {
      let a=(vec3f(node.xyz&vec3u(65535u))-origin)*idir;
      let b=(vec3f(node.xyz>>vec3u(16u))-origin)*idir;
      let lo=min(a,b);
      let hi=max(a,b);
      let miss=min(min(hi.x,hi.y),min(hi.z,hit.t))<max(max(lo.x,lo.y),max(lo.z,.026));
      if(miss||!leaf){
        k=select(k,max(k,node.w),miss&&!leaf);
        continue;
      }
    }
    let ids=hierarchy[node.w&0x7fffffffu];
    for(var at=0u;at<4u;at++){
      let id=ids[at];
      if(id==0u){break;}
      let A=xyz[faces[id-1u]].xyz;
      let AB=xyz[faces[id]].xyz-A;
      let AC=xyz[faces[id+1u]].xyz-A;
      let p=cross(d,AC);
      let det=dot(AB,p);
      let delta=o-A;
      let q=cross(delta,AB);
      let recip=1./select(1.,det,abs(det)>1.e-10);
      let u=dot(delta,p)*recip;
      let v=dot(d,q)*recip;
      let t=dot(AC,q)*recip;
      if((abs(det)>1.e-10)&(u>=0.)&(v>=0.)&(u+v<=1.)&(t>.026)&(t<hit.t)){
        hit=Intersection(id,t,vec2f(u,v));
      }
    }
  }
  return hit;
}
fn coordinates(i:u32)->vec4f{
  return vec4f(bitcast<f32>(attrs[5u*i+1u]),bitcast<f32>(attrs[5u*i+2u]),unpack2x16unorm(attrs[5u*i+3u]));
}
// Interpolate colour, texture coordinates and the irradiance chart at the
// actual point of intersection. Bounce samples do not need to read the atlas.
fn raySurface(hit:Intersection,d:vec3f,level:f32,chart:bool)->MaterialHit{
  let i=hit.face-1u;
  let ia=faces[i];
  let ib=faces[i+1u];
  let ic=faces[i+2u];
  let a=xyz[ia];
  let b=xyz[ib];
  let c=xyz[ic];
  let w=vec3f(1.-hit.uv.x-hit.uv.y,hit.uv);
  let n=normalize(cross(b.xyz-a.xyz,c.xyz-a.xyz));
  let normal=select(-n,n,dot(n,d)<0.);
  let tint=unpack4x8unorm(bitcast<u32>(a.w)).rgb*w.x+
           unpack4x8unorm(bitcast<u32>(b.w)).rgb*w.y+
           unpack4x8unorm(bitcast<u32>(c.w)).rgb*w.z;
  let m=materials[bitcast<u32>(a.w)>>24u];
  let uv=coordinates(ia)*w.x+coordinates(ib)*w.y+coordinates(ic)*w.z;
  let layer=i32(m.channels.x);
  var texel=vec3f(1.);
  if(m.channels.w>.5){
    texel=textureSampleLevel(pigment,linearWrap,uv.xy,i32(m.channels.w)-1,level+.67).rgb;
  }else if(m.channels.z>1500.){
    texel=textureSampleLevel(prints,linearWrap,uv.xy,layer,level-.893).rgb;
  }else if(m.channels.z>700.){
    texel=textureSampleLevel(color1k,linearWrap,uv.xy,layer,level).rgb;
  }else if(layer>=0){
    texel=textureSampleLevel(color512,linearWrap,uv.xy,layer,max(1.,level-1.)).rgb;
  }
  let c0=min(m.base.rgb*tint*tint*texel,vec3f(1.));
  var gi=vec3f(0.);
  if(chart){
    var incident=unpack4x8unorm(attrs[ia*5u+4u]).rgb*w.x+
                 unpack4x8unorm(attrs[ib*5u+4u]).rgb*w.y+
                 unpack4x8unorm(attrs[ic*5u+4u]).rgb*w.z;
    if(uv.z>0.){incident=textureSampleLevel(bake,linearClamp,uv.zw,0.).rgb;}
    gi=incident*incident*incident*incident*8.*F.sky.w;
  }
  // Secondary rays use the average metal coverage from the same scan.
  var glow=m.base.w*circuit(m.circuit.x);
  if(glow>0.&&chart){
    let p=a.xyz*w.x+b.xyz*w.y+c.xyz*w.z;
    for(var j=0u;j<u32(F.switchboard.x);j++){
      let f=F.failures[j];
      let q=lampOffset(f,p);
      if(dot(q,q)<square(f.center.w+.009)){glow*=lampRemainder(f);break;}
    }
  }
  return MaterialHit(normal,c0*(1.-.45*m.circuit.z),gi,glow);
}


// The same binned cuts feed glass shading and the flare and diffuse
// estimators. Their coordinates follow the sliding leaves and suspension.
@group(2) @binding(4) var<uniform> paneCuts:array<vec4f,448>;
fn throughPane(at:vec3f,d:vec3f)->bool{
  let q=at-vec3f(0.,0.,F.train.y);
  let bin=vec2u(paneCuts[clamp(i32(floor(q.z*.5))+32,0,63)].xy);
  var fixed=false;
  var sash=false;
  for(var i=bin.x;i<bin.x+bin.y;i++){
    let cut=paneCuts[i];
    let radius=.026+.139*smoothstep(.15,.51,-cut.w);
    let offset=cut.xyz-q;
    // Project into the actual recessed pane before testing the radius.
    let axis=select(d.x,d.z,abs(cut.z)>22.79);
    let plane=select(offset.x,offset.z,abs(cut.z)>22.79);
    if(abs(axis)<.004||abs(plane)>.157){continue;}
    let miss=offset-d*(plane/axis);
    if(dot(miss,miss)>=radius*radius){continue;}
    let point=at+d*(plane/axis);
    if(abs(cut.z)>22.79){
      // A cab cut stops at the centre pillar and the opposite windscreen.
      let u=point.x-F.train.x;
      if(u*(cut.x-F.train.x)>0.&&abs(abs(u)-.532)<.472&&abs(point.y-1.435)<.504){return true;}
      continue;
    }
    // A sliding pane disappears behind the jamb and then the adjacent
    // fixed window. A cut through the rear layer cannot open the front.
    let frame=abs(panelLocal(at.z));
    let local=abs(panelLocal(point.z));
    let travel=F.crossing.x*.682;
    if(abs(cut.x-F.train.x)<1.254){
      if(abs(local-.345-travel)>.231||abs(point.y-1.419)>.477){continue;}
      let back=abs(panelLocal(at.z+.14*d.z/abs(d.x)));
      if(frame<.6705&&local<.664&&back<.663){return true;}
      sash=true;
    }else{
      // Stop at the fixed bay surround, mullion and ventilator strip.
      let bay=abs(carLocal(point.z));
      if(min(frame,local)<.883||abs(bay-2.61)<.083||bay>7.193||
         abs(point.y-1.422)>.497||abs(point.y-1.6875)<.0275||
         (point.y-1.68)*(cut.y-1.68)<0.){continue;}
      let leaf=abs(panelLocal(at.z+.08*d.z/abs(d.x)));
      if(leaf>.69+travel){return true;}
      fixed=true;
    }
    if(fixed&&sash){return true;}
  }
  return false;
}
fn throughWall(at:vec3f,inward:vec3f)->bool{
  if(at.y<.064||at.y>2.067){return false;}
  if(F.crossing.x>.001&&abs(at.x-F.train.x)>1.309&&abs(inward.x)>.008){
    let shift=inward/abs(inward.x);
    let frame=panelLocal(at.z);
    let leaf=frame+.08*shift.z;
    let back=frame+.14*shift.z;
    let y=at.y+.14*shift.y;
    if(abs(frame)<.6705&&abs(leaf)<min(.664,F.crossing.x*.682)&&
       abs(back)<.663&&y>.068&&y<2.06){return true;}
  }
  return throughPane(at,inward);
}
// Crossing an open near doorway does not imply the far wall is visible.
// Also test the exit for a flare already inside the car.
fn coachContact(p:vec3f,d:vec3f,far:f32)->f32{
  if(F.train.w<.001){return far;}
  let b=vec3f(F.train.x,.835,F.train.y)-p;
  let h=vec3f(1.31,1.658,22.985);
  let inv=1./select(d,vec3f(.0000001),abs(d)<vec3f(.0000001));
  let lo=b*inv-h*abs(inv);
  let hi=b*inv+h*abs(inv);
  let entry=max(max(lo.x,lo.y),lo.z);
  let exit=min(min(hi.x,hi.y),hi.z);
  if(max(.001,entry)>=min(far,exit)){return far;}
  if(entry>.001&&!throughWall(p+d*entry,d)){return entry;}
  // The raised passenger floor is solid. Stop rays entering from the
  // vestibule before they can leak onto the track bed.
  let deck=(.035-p.y)*inv.y;
  if(deck>max(.001,entry)&&deck<min(far,exit)){return deck;}
  if(exit<far&&!throughWall(p+d*exit,-d)){return exit;}
  return far;
}
