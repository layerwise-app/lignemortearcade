// ASTC 4x4 LDR. A single partition covers 16 texels. Direct RGBA
// endpoints use 192 levels with eight interpolation weights, or 48
// levels with either 16 weights or two independent four-level planes.
// See the Khronos Data Format Specification, ASTC sections 2D block mode,
// integer sequence encoding, LDR endpoint mode 12 and weight decoding.
const sixteen=array<f32,16>(0.,4.,8.,12.,17.,21.,25.,29.,35.,39.,43.,47.,52.,56.,60.,64.);
const eight=array<f32,8>(0.,9.,18.,27.,37.,46.,55.,64.);
struct Endpoint{
  m:vec4u,
  t:vec4u,
  p:vec4f,
}
fn endpoint(x:vec4f,reduced:bool)->Endpoint{
  // Endpoint codes alternate between low values and their complements.
  let p=clamp(x,vec4f(0),vec4f(255));
  let inverse=p>vec4f(127.5);
  let u=min(vec4u(select(95u,23u,reduced)),vec4u(round(min(p,255.-p)*select(191./255.,47./255.,reduced))));
  let j=u/3u;
  let t=u%3u;
  let d=select((j<<vec4u(4))|(j>>vec4u(4)),(j<<vec4u(6))|j,reduced);
  let v=(d+t*select(5u,22u,reduced))>>vec4u(2);
  return Endpoint(j*2u+vec4u(inverse),t,vec4f(select(v,255u-v,inverse)));
}
fn trits(x:u32,y:u32,z:u32,w:u32,v:u32)->u32{
  // Pack up to five base-three digits. A partial group is zero extended.
  var c=x|(y<<2u)|(z<<4u);
  if(z==2u){c=select(3u|(x<<2u)|(y<<4u),12u|x,y==2u);}
  if(v!=2u){return c|(w<<5u)|(v<<7u);}
  if(w!=2u){return c|96u|(w<<7u);}
  return 28u|(c&3u)|((c&28u)<<3u);
}
fn interleave(a:Endpoint,b:Endpoint,reduced:bool)->vec2u{
  let u=trits(a.t.r,b.t.r,a.t.g,b.t.g,a.t.b);
  let v=trits(b.t.b,a.t.a,b.t.a,0u,0u);
  let bits=select(6u,4u,reduced);
  // Interleave groups of 2+2+1+2+1 trit bits in each integer sequence.
  let lo=a.m.r|((u&3u)<<bits)|(b.m.r<<(bits+2u))|(((u>>2u)&3u)<<(bits*2u+2u))
    |(a.m.g<<(bits*2u+4u))|(((u>>4u)&1u)<<(bits*3u+4u))|(b.m.g<<(bits*3u+5u))|(((u>>5u)&3u)<<(bits*4u+5u));
  let hi=a.m.b|((u>>7u)<<bits)|(b.m.b<<(bits+1u))|((v&3u)<<(bits*2u+1u))
    |(a.m.a<<(bits*2u+3u))|(((v>>2u)&3u)<<(bits*3u+3u))|(b.m.a<<(bits*3u+5u))|((v>>4u)<<(bits*4u+5u));
  return vec2u(lo,hi);
}
fn contract(a:Endpoint,b:Endpoint)->bool{
  // Direct interpolation requires nondecreasing RGB sums. Invert all
  // weights when the endpoints are swapped to avoid blue contraction.
  return dot(a.p.rgb-b.p.rgb,vec3f(1))>0.;
}
fn fit(pts:array<vec4f,16>,mean:vec4f,cov:mat4x4f,x:vec4f,y:vec4f)->vec4u{
  var a=endpoint(x,false);
  var b=endpoint(y,false);
  if(contract(a,b)){let tmp=a;a=b;b=tmp;}
  let d=b.p-a.p;
  let scale=7./max(.001,normSq(d));
  var ix=vec2u(0);
  var error=vec4f(0);
  for(var i=0u;i<16u;i++){
    let p=pts[i]-a.p;
    let k=u32(clamp(round(dot(p,d)*scale),0.,7.));
    let delta=p-d*(eight[k]/64.);
    error+=delta*delta;
    ix[i/8u]|=k<<(3u*(i&7u));
  }
  let rgb=interleave(a,b,false);
  var base=vec4u(0x53u|(12u<<13u)|(rgb.x<<17u),(rgb.x>>15u)|(rgb.y<<16u),
    (rgb.y>>16u)|reverseBits(ix.y>>8u),reverseBits(ix.x|(ix.y<<24u)));
  var mse=dot(error,vec4f(1));
  if(mse<=142.){return base;}
  // On high contrast edges try twice the interpolation precision before
  // splitting any channels. Quantized endpoints leave room for 64 weight bits.
  if(normSq(d)>1800.){
    a=endpoint(x,true);
    b=endpoint(y,true);
    if(contract(a,b)){let tmp=a;a=b;b=tmp;}
    let grad=b.p-a.p;
    let gain=15./max(.001,normSq(grad));
    var errors=vec4f(0);
    ix=vec2u(0);
    for(var i=0u;i<16u;i++){
      let p=pts[i]-a.p;
      let k=u32(clamp(round(dot(p,grad)*gain),0.,15.));
      let delta=p-grad*(sixteen[k]/64.);
      errors+=delta*delta;
      ix[i/8u]|=k<<(4u*(i&7u));
    }
    let value=dot(errors,vec4f(1));
    if(value<mse){
      let enc=interleave(a,b,true);
      base=vec4u(0x242u|(12u<<13u)|(enc.x<<17u),(enc.x>>15u)|(enc.y<<8u),
        reverseBits(ix.y),reverseBits(ix.x));
      error=errors;
      mse=value;
    }
  }
  // Give the component with the largest residual its own weight plane.
  var j=3u;
  if(error.x>error[j]){j=0u;}
  if(error.y>error[j]){j=1u;}
  if(error.z>error[j]){j=2u;}
  var mask=vec4f(1);
  mask[j]=0.;
  let v=axis(mat4x4f(cov[0]*mask*mask.x,cov[1]*mask*mask.y,cov[2]*mask*mask.z,cov[3]*mask*mask.w))*mask;
  var low=vec2f(0);var high=vec2f(0);
  for(var i=0u;i<16u;i++){
    let p=pts[i]-mean;
    let s=vec2f(dot(v,p),p[j]);
    low=min(low,s);high=max(high,s);
  }
  a=endpoint(mean+v*low.x+(1.-mask)*low.y,true);
  b=endpoint(mean+v*high.x+(1.-mask)*high.y,true);
  if(contract(a,b)){let tmp=a;a=b;b=tmp;}
  let step=b.p-a.p;
  let other=step*mask;
  let coeff=3./max(vec2f(.001),vec2f(normSq(other),step[j]*step[j]));
  var total=0.;
  ix=vec2u(0);
  for(var i=0u;i<16u;i++){
    let p=pts[i]-a.p;
    let k=vec2u(clamp(round(vec2f(dot(p,other),p[j]*step[j])*coeff),vec2f(0),vec2f(3)));
    total+=normSq(p-(other*coarse[k.x]+(step-other)*coarse[k.y])/64.);
    ix[i/8u]|=(k.x|(k.y<<2u))<<(4u*(i&7u));
  }
  if(total>=mse){return base;}
  let pair=interleave(a,b,true);
  return vec4u(0x442u|(12u<<13u)|(pair.x<<17u),(pair.x>>15u)|(pair.y<<8u)|(j<<30u),
    reverseBits(ix.y),reverseBits(ix.x));
}
