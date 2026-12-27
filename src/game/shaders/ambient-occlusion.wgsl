@group(2) @binding(0) var depthTex:texture_depth_2d;
@group(2) @binding(1) var paintTex:texture_2d<f32>;
@group(2) @binding(2) var normalTex:texture_2d<u32>;
@group(2) @binding(3) var bounceTex:texture_2d<u32>;

fn pixelAt(uv:vec2f)->vec2i{return clamp(vec2i(F.size.xy*uv),vec2i(0),vec2i(F.size.xy)-1);}
fn sampleAO(uv:vec2f,origin:vec3f,n:vec3f,hand:bool,jitter:f32,d:f32)->f32{
  let radius=select(.478,.067,hand);
  let uvRadius=min(.112,radius*.79/max(d,.15));
  let angle=jitter*6.283185;
  var dir=vec2f(cos(angle),sin(angle));
  var occlusion=0.;
  var weight=.00001;
  let taps=select(9u,14u,F.lamp.w>.86);
  for(var i=0u;i<taps;i++){
    let f=(f32(i)+.63)/f32(taps);
    let st=uv+min(uvRadius*.9,.136)*vec2f(F.size.y/F.size.x,1.)*dir*(.056+.944*f*f);
    dir=mat2x2f(-.73737,.67549,-.67549,-.73737)*dir;
    let q=pixelAt(st);
    let z=readZ(depthTex,q);
    let same=(z>1.)==hand;
    let tap=select(position(st,z),handPos(st,z),hand)-origin;
    let distance=length(tap);
    let falloff=1.-smoothstep(.0,radius,distance);
    let norm=max(0.,dot(n,tap)/max(.0001,distance)-.113);
    occlusion+=select(0.,norm*falloff,same);
    weight+=1.;
  }
  return clamp(1.-F.tuning.y*occlusion/weight*2.85,.137,1.);
}
// Interpolate soft contact over the actual limb positions. A sole lifted
// during a stride will stop touching the ground before the next heel plants.
fn contact(p:vec3f,n:vec3f)->f32{
  var bits=contacts.local[lightCell(p)];
  var visibility=1.;
  while(any(bits!=vec2u(0))){
    let id=pop(&bits);
    let b=contacts.bounds[id];
    let rel=b.xyz-p;
    if(dot(rel,rel)>square(b.w+.59)){continue;}
    var near=0.;
    for(var j=0u;j<12u;j++){
      let c=contacts.limbs[id*12u+j];
      let a=c.base.xyz-p;
      let d=a+c.axis.xyz*sat(-dot(a,c.axis.xyz)*c.axis.w);
      let gap=length(d)-c.base.w;
      let facing=smoothstep(-c.base.w,c.base.w,dot(d,n));
      let falloff=1.-smoothstep(-.02,.051+2.55*c.base.w,gap);
      near=max(near,falloff*facing);
    }
    visibility*=1.-near*.726;
  }
  return visibility;
}
@fragment fn ambientOcclusion(v:FullVertex)->@location(0) vec2f {
  let pix=pixelAt(v.uv);
  let uv=(vec2f(pix)+.5)*F.size.zw;
  let z=readZ(depthTex,pix);
  let hand=z>1.;
  let p=select(position(uv,z),handPos(uv,z),hand);
  let distance=length(p-F.eye.xyz);
  let bits=textureLoad(normalTex,pix,0).x;
  let normal=surfaceNormal(bits);
  let jitter=ign(v.pixel.xy+F.screen.z*vec2f(5.71,1.81)*F.screen.y);
  var ao=1.;
  if(F.tuning.y>0.&&z>.00001){ao=sampleAO(uv,p,normal,hand,jitter,distance);}
  if(z>.00001&&!isMoving(bits)){ao*=contact(p,normal);}
  return vec2f(distance,ao);
}
