// BC7 encoder for opaque materials and packed PBR maps. One invocation
// encodes a 4×4 block. Mode 6 gives 16 levels along a fitted line in RGBA.
// Mode 5 can split off a poorly correlated channel (e.g. height from XY).
fn quantise(p:vec4f)->vec4u {
  // One common precision bit per endpoint in mode 6.
  let a=clamp(round(p*.5),vec4f(0),vec4f(127))*2.;
  let b=clamp(round((p-1.)*.5),vec4f(0),vec4f(127))*2.+1.;
  return vec4u(select(a,b,normSq(b-p)<normSq(a-p)));
}
fn mode6(a:vec4u,b:vec4u,ix:vec2u)->vec4u {
  let x=a>>vec4u(1);
  let y=b>>vec4u(1);
  let lo=64u|(x.r<<7u)|(y.r<<14u)|(x.g<<21u)|(y.g<<28u);
  let hi=(y.g>>4u)|(x.b<<3u)|(y.b<<10u)|(x.a<<17u)|(y.a<<24u)|(a.r<<31u);
  return vec4u(lo,hi,ix.x|(b.r&1u),ix.y);
}
fn rotate(v:vec4f,r:u32)->vec4f {
  switch r {
    case 1u:{return v.wyzx;}
    case 2u:{return v.xwzy;}
    case 3u:{return v.xywz;}
    default:{return v;}
  }
}
fn mode5(x:vec4u,y:vec4u,ii:u32,jj:u32,r:u32)->vec4u {
  let lo=32u|(r<<6u)|(x.r<<8u)|(y.r<<15u)|(x.g<<22u)|(y.g<<29u);
  let hi=(y.g>>3u)|(x.b<<4u)|(y.b<<11u)|(x.a<<18u)|(y.a<<26u);
  return vec4u(lo,hi,(y.a>>6u)|(ii<<2u),(ii>>30u)|(jj<<1u));
}
fn fit(pts:array<vec4f,16>,mean:vec4f,cov:mat4x4f,x:vec4f,y:vec4f)->vec4u{
  var a=quantise(x);var b=quantise(y);
  if(normSq(pts[0]-vec4f(a))>normSq(pts[0]-vec4f(b))){
    let old=a;a=b;b=old;
  }
  let d=vec4f(b)-vec4f(a);
  let weight=15./max(.001,normSq(d));
  var ix=vec2u(0);
  var error=vec4f(0.);
  for(var i=0u;i<16u;i++){
    let k=u32(clamp(round(dot(pts[i]-vec4f(a),d)*weight),0.,select(15.,7.,i==0u)));
    let delta=pts[i]-floor(vec4f(a)+d*(weights[k]/64.)+.5);
    error+=delta*delta;
    if(i<8u){ix.x|=k<<max(1u,i*4u);}else{ix.y|=k<<((i-8u)*4u);}
  }
  var best=mode6(a,b,ix);
  let mse=dot(error,vec4f(1));
  if(mse>142.){
    var r=0u;var largest=error.a;
    if(error.x>largest){largest=error.x;r=1u;}
    if(error.y>largest){largest=error.y;r=2u;}
    if(error.z>largest){r=3u;}
    let mask=rotate(vec4f(1,1,1,0),r);
    let temp=mat4x4f(cov[0]*mask*mask.x,cov[1]*mask*mask.y,cov[2]*mask*mask.z,cov[3]*mask*mask.w);
    let v=rotate(axis(temp),r).xyz;
    let m=rotate(mean,r);
    var small=vec2f(0.);var big=vec2f(0.);
    for(var i=0u;i<16u;i++){
      let p=rotate(pts[i],r)-m;
      let s=vec2f(dot(v,p.xyz),p.w);
      small=min(small,s);big=max(big,s);
    }
    let factor=vec4f(127./255.,127./255.,127./255.,1.);
    var l=vec4u(round(clamp(m+vec4f(small.x*v,small.y),vec4f(0),vec4f(255))*factor));
    var h=vec4u(round(clamp(m+vec4f(big.x*v,big.y),vec4f(0),vec4f(255))*factor));
    let lo=vec4f(vec4u((l.rgb<<vec3u(1))|(l.rgb>>vec3u(6)),l.w));
    let hi=vec4f(vec4u((h.rgb<<vec3u(1))|(h.rgb>>vec3u(6)),h.w));
    let anchor=2.*rotate(pts[0],r)-lo-hi;
    let flip=dot(anchor.xyz,hi.xyz-lo.xyz)>0.;
    let invert=vec4<bool>(flip,flip,flip,anchor.w*(hi.w-lo.w)>0.);
    let startPt=select(lo,hi,invert);
    let step=select(hi,lo,invert)-startPt;
    let coeff=3./max(vec2f(.001),vec2f(dot(step.xyz,step.xyz),step.w*step.w));
    var ii=0u;var jj=0u;var total=0.;
    for(var i=0u;i<16u;i++){
      let p=rotate(pts[i],r)-startPt;
      let uv=round(vec2f(dot(step.xyz,p.xyz),step.w*p.w)*coeff);
      let k=vec2u(clamp(uv,vec2f(0),vec2f(select(3.,1.,i==0u))));
      let w=vec2f(coarse[k.x],coarse[k.y])/64.;
      total+=normSq(p-floor(step*w.xxxy+.5));
      let s=max(1u,2u*i)-1u;
      ii|=k.x<<s;jj|=k.y<<s;
    }
    if(total<mse){best=mode5(select(l,h,invert),select(h,l,invert),ii,jj,r);}
  }
  return best;
}
