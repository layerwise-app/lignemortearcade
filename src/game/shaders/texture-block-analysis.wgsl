// Shared 4x4 block analysis for BC7 and ASTC material textures.
@group(0) @binding(0) var source:texture_2d<f32>;
@group(0) @binding(1) var<storage,read_write> blocks:array<vec4u>;
const weights=array<f32,16>(0.,4.,9.,13.,17.,21.,26.,30.,34.,38.,43.,47.,51.,55.,60.,64.);
const coarse=array<f32,4>(0.,21.,43.,64.);
fn normSq(x:vec4f)->f32{return dot(x,x);}
fn axis(c:mat4x4f)->vec4f{
  var v=c[0];
  // A separate height gradient can have as much variance as every RGB
  // component. Prefer the column with the strongest joint variation so
  // power iteration starts on the correlated plane, even at an exact tie.
  if(normSq(c[1])>normSq(v)){v=c[1];}
  if(normSq(c[2])>normSq(v)){v=c[2];}
  if(normSq(c[3])>normSq(v)){v=c[3];}
  v=normalize(v+vec4f(.00001));
  for(var i=0;i<3;i++){v=normalize(c*v+vec4f(.00001));}
  return v;
}
@compute @workgroup_size(8,8) fn encode(@builtin(global_invocation_id) id:vec3u){
  let size=textureDimensions(source);
  let start=id.xy*4u;
  if(any(start>=size)){return;}
  let offset=id.y*((size.x+63u)/64u*16u)+id.x;
  var pts:array<vec4f,16>;
  var mean=vec4f(0.);
  for(var i=0u;i<16u;i++){
    let uv=min(size-1u,start+vec2u(i&3u,i>>2u));
    let p=round(textureLoad(source,uv,0)*255.);
    pts[i]=p;mean+=p;
  }
  mean*=.0625;
  var cov=mat4x4f();
  for(var i=0u;i<16u;i++){
    let d=pts[i]-mean;
    cov+=mat4x4f(d.x*d,d.y*d,d.z*d,d.w*d);
  }
  let dir=axis(cov);
  var low=0.;var high=0.;
  for(var i=0u;i<16u;i++){
    let d=dot(pts[i]-mean,dir);
    low=min(low,d);high=max(high,d);
  }
  // Least squares update of both endpoints at their actual decoder weights.
  var x=mean+dir*low;
  var y=mean+dir*high;
  let unit=dir*15./max(.001,high-low);
  var sum=0.;var sum2=0.;var rgb=vec4f(0.);
  for(var i=0u;i<16u;i++){
    let t=weights[u32(clamp(round(dot(pts[i]-x,unit)),0.,15.))]/64.;
    sum+=t;sum2+=t*t;rgb+=pts[i]*t;
  }
  let det=sum2*16.-sum*sum;
  if(det>.00001){
    x=(mean*sum2*16.-rgb*sum)/det;
    y=(rgb*(16.-sum)-mean*(16.*(sum-sum2)))/det;
  }
  blocks[offset]=fit(pts,mean,cov,x,y);
}
