struct Source { pos:vec4f, energy:vec4f, axis:vec4f, circuit:vec4f }
@group(1) @binding(0) var shadowSun:texture_depth_2d;
@group(1) @binding(1) var shadowActors:texture_depth_2d;
@group(1) @binding(2) var shadowLamp:texture_depth_2d;
@group(1) @binding(3) var shadowOmni:texture_2d_array<f32>;
@group(1) @binding(4) var probes:texture_3d<f32>;
@group(1) @binding(5) var<storage,read> lights:array<Source>;
@group(1) @binding(6) var<storage,read> grid:array<u32>;
@group(1) @binding(7) var<storage,read> contacts:ContactGrid;
@group(1) @binding(8) var equipmentSun:texture_depth_2d;
@group(1) @binding(9) var equipmentKey:texture_depth_2d;
@group(1) @binding(10) var reserve:texture_3d<f32>;
@group(1) @binding(11) var signalDepth:texture_2d_array<f32>;
@group(1) @binding(12) var shadowExpress:texture_depth_2d;
@group(1) @binding(13) var lightTransfer:texture_3d<f32>;
@group(1) @binding(14) var silhouette:texture_2d_array<f32>;

// Decode and compare the four shadow distances before interpolating.
// The angular spread increases with distance from the flame or lamp.
fn occludedAir(i:u32,delta:vec3f)->f32{
  if((u32(F.vapor.x)&(1u<<i))==0u){return 1.;}
  let d=length(delta);
  if(d<.071||d>11.4){return 1.;}
  let uv=oct(-delta);
  let map=textureGather(0,silhouette,linearClamp,uv,i32(i));
  let blur=.083+d*.052;
  let lit=smoothstep(vec4f(-blur),vec4f(blur),map*12.-d+.035);
  let t=fract(uv*vec2f(textureDimensions(silhouette))-.5);
  return .11+.89*mix(mix(lit.w,lit.z,t.x),mix(lit.x,lit.y,t.x),t.y);
}
fn scattered(p:vec3f,n:vec3f,air:bool)->vec3f{
  let dim=vec3f(textureDimensions(lightTransfer))*vec3f(1.,.5,1.);
  let cell=p-floor(F.eye.xyz)+.5*dim;
  let edge=min(cell,dim-1.-cell);
  let fade=smoothstep(.0,2.21,min(edge.x,min(edge.y,edge.z)));
  if(fade<=0.){return vec3f(0.);}
  let uv=(cell+.5)/dim*vec3f(1.,.5,1.);
  let light=textureSampleLevel(lightTransfer,linearClamp,uv,0.);
  if(air){return light.rgb*fade;}
  let axis=textureSampleLevel(lightTransfer,linearClamp,uv+vec3f(0.,.5,0.),0.).rgb;
  let orientation=clamp(dot(n,axis)/max(.00001,light.a),-1.,1.);
  return light.rgb*fade*(.27+.22*orientation);
}
fn signalVisibility(i:i32,toSource:vec3f)->f32{
  return signalFactor(signalDepth,i,toSource);
}
fn toolVisibility(depth:texture_depth_2d,c:vec4f,soft:f32)->f32{
  let uv=toUV(c);
  let z=c.z-.000243;
  let a=vec2f(.98,.47)*soft/vec2f(textureDimensions(depth));
  let b=vec2f(a.y,-a.x);
  return .2*(textureSampleCompareLevel(depth,compare,uv,z)+
    textureSampleCompareLevel(depth,compare,uv+a,z)+textureSampleCompareLevel(depth,compare,uv-a,z)+
    textureSampleCompareLevel(depth,compare,uv+b,z)+textureSampleCompareLevel(depth,compare,uv-b,z));
}
fn outOfBounds(uv:vec2f)->bool {return any(abs(uv-.5)>vec2f(.5));}
fn shadowOfSun(p:vec3f,tap:bool)->f32{
  let c=F.sunMatrix*vec4f(p,1.);
  let uv=toUV(c);
  if(outOfBounds(uv)){return 0.;}
  let z=c.z-.000052;
  var staticV=textureSampleCompareLevel(shadowSun,compare,uv,z);
  if(tap){
    let h=vec2f(.79,.43)/vec2f(textureDimensions(shadowSun));
    staticV+=textureSampleCompareLevel(shadowSun,compare,uv+h,z);
    staticV+=textureSampleCompareLevel(shadowSun,compare,uv-h,z);
    staticV+=textureSampleCompareLevel(shadowSun,compare,uv+vec2f(h.y,-h.x),z);
    staticV+=textureSampleCompareLevel(shadowSun,compare,uv+vec2f(-h.y,h.x),z);
    staticV*=.2;
  }
  let local=F.nearby*vec4f(p,1.);
  let st=toUV(local);
  if(outOfBounds(st)||staticV<.001){return staticV;}
  let occluder=textureSampleCompareLevel(shadowActors,compare,st,local.z-.000178);
  let t=smoothstep(.417,.50,max(abs(st.x-.5),abs(st.y-.5)));
  return staticV*mix(occluder,1.,t);
}
fn visibility(uv:vec2f,i:u32,dist:f32,radius:f32)->f32{
  let uvp=uv*vec2f(textureDimensions(shadowOmni));
  let frac=fract(uvp-.5);
  let v=textureGather(0,shadowOmni,linearClamp,uv,i32(i)).wzxy;
  let eps=.037+.014*dist;
  let s=smoothstep(vec4f(-eps*2.),vec4f(eps*.2),v*v*radius-dist+eps);
  return mix(mix(s.x,s.y,frac.x),mix(s.z,s.w,frac.x),frac.y);
}
fn probeUV(p:vec3f)->vec3f {
  let res=vec3f(textureDimensions(reserve))*vec3f(1,1,.2);
  return clamp((p-F.probes.xyz)/F.probes.w+vec3f(.5),vec3f(.5),res-.5)/res;
}
fn sampleField(uv:vec3f,index:f32)->vec3f{
  let p=vec3f(uv.xy,(index+uv.z)*.2);
  if(F.key.z>=1.){return textureSampleLevel(reserve,linearClamp,p,0.).rgb;}
  let a=textureSampleLevel(probes,linearClamp,vec3f(uv.xy,(index+uv.z)/6.),0.).rgb;
  if(F.key.z<=0.){return a;}
  return mix(a,textureSampleLevel(reserve,linearClamp,p,0.).rgb,F.key.z);
}
fn sh(uv:vec3f,n:vec3f)->vec3f{
  return max(vec3f(0),sampleField(uv,0.)+sampleField(uv,1.)*n.x+sampleField(uv,2.)*n.y+sampleField(uv,3.)*n.z);
}
fn torchVisibility(p:vec3f)->f32{
  let c=F.torchMatrix*vec4f(p,1.);
  let uv=toUV(c);
  if(c.w<.04||outOfBounds(uv)){return 0.;}
  let z=c.z/c.w-.000077;
  let texel=1.37/vec2f(textureDimensions(shadowLamp));
  let first=textureSampleCompareLevel(shadowLamp,compare,uv,z);
  if(F.lamp.w<.86&&c.w>9.){return first;}
  return (first*2.+textureSampleCompareLevel(shadowLamp,compare,uv+texel,z)
    +textureSampleCompareLevel(shadowLamp,compare,uv-texel,z)
    +textureSampleCompareLevel(shadowLamp,compare,uv+vec2f(texel.x,-texel.y),z)
    +textureSampleCompareLevel(shadowLamp,compare,uv-vec2f(texel.x,-texel.y),z))/6.;
}
fn ggx(n:vec3f,v:vec3f,l:vec3f,rough:f32,f0:vec3f,diffuse:vec3f,spread:f32)->vec3f {
  let nl=sat(dot(n,l));
  let nv=max(dot(n,v),.001);
  let h=normalize(v+l);
  let nh=sat(dot(n,h));
  let vh=sat(dot(v,h));
  let a=max(rough*rough,.006);
  let alpha2=min(1.,a*a+spread*spread);
  let f=f0+(1.-f0)*pow5(1.-vh);
  let d=alpha2/max(.00000016,square(nh*nh*(alpha2-1.)+1.));
  let gv=nl*sqrt(nv*nv*(1.-alpha2)+alpha2);
  let gl=nv*sqrt(nl*nl*(1.-alpha2)+alpha2);
  let vis=.5/max(.001,gv+gl);
  // A bumped normal can turn below the horizon on a visible triangle.
  // Suppress its specular term continuously, preserving diffuse wrap.
  let horizon=sat(nv*9.);
  return (diffuse*(1.-f)+f*d*vis*horizon)*nl;
}

fn railVisibility(p:vec3f)->f32 {
  let clip=F.headlamps*vec4f(p,1.);
  if(clip.w<.133){return 1.;}
  let uv=toUV(clip);
  if(outOfBounds(uv)){return 1.;}
  return textureSampleCompareLevel(shadowExpress,compare,uv,clip.z/clip.w-.000049);
}
// Shadow local bulbs across the moving car. Interior lights spill farther
// when a pair of doors retracts. A bright strip stays behind the pillars.
fn railOcclusion(p:vec3f,end:vec3f)->f32{
  let a=p-vec3f(F.train.x,.961,F.train.y);
  let b=end-p;
  // A low lamp can clear the sill at the centre plane while its ray
  // actually enters through the floor or a steel panel. Intersect the
  // wall on the lamp side and only admit light through an open aperture.
  if(end.y<.862 && abs(a.x)<1.23 && abs(a.z)<22.98 && a.y>-.93 && a.y<1.23){
    let side=end.x-F.train.x;
    if(abs(side)<1.235){return select(1.,.003,end.y<.032);}
    let wall=p+((1.235*sign(side)-a.x)/b.x)*b;
    let edge=abs(panelLocal(wall.z));
    let clear=.682*F.crossing.x;
    let door=(1.-smoothstep(clear-.071,clear+.071,edge))*smoothstep(0.,.09,clear);
    let pane=.427*smoothstep(.751,.95,wall.y);
    return .003+smoothstep(.021,.166,wall.y)*max(door*.994,pane);
  }
  let k=clamp(-a.x/select(b.x,.00001,abs(b.x)<.00001),.001,.999);
  let hit=a+k*b;
  if(abs(hit.z)>22.98||abs(hit.x)>1.23||abs(hit.y)>1.34){return 1.;}
  let d=abs(panelLocal(hit.z+F.train.y));
  let glass=smoothstep(-.29,.084,hit.y)*.38;
  let entry=(1.-smoothstep(.06,.67,d))*F.crossing.x;
  return .118+.88*max(glass,entry);
}
fn carInterior(p:vec3f)->f32 {
  let d=abs(p-vec3f(F.train.x,.95,F.train.y));
  return (1.-smoothstep(1.18,1.34,d.x))*(1.-smoothstep(21.98,23.04,d.z))*
    (1.-smoothstep(1.18,1.51,d.y));
}
fn coachHue(z:f32)->vec3f {
  let car=floor((z-F.train.y)/15.36+.5);
  let flick=.45+.55*smoothstep(-.93,-.49,sin(floor(F.time.x*15.)+3.14*car));
  let color=select(vec3f(.97,.469,.156),vec3f(.381,.716,.812),car==0.);
  return color*flick+vec3f(.72,.127,.034)*F.crossing.w;
}
fn powerArc(z:f32)->f32 {
  let surge=F.crossing.w;
  return surge*(.7+.3*sin(38.*F.time.x+z))*(.82+.18*cos(8.*z));
}
