@group(1) @binding(6) var reflectedField:texture_2d_array<f32>;

// Adjacent samples are always selected within one volume. A door jamb
// cannot blend the observation from a platform with a ticket hall.
struct ProbeLine {
  p:vec3f,
  address:i32,
  t:f32
}
fn probeRow(x:f32,y:f32,start:f32,count:i32,index:i32,z:f32)->ProbeLine{
  let u=clamp((z-start)/6.,0.,f32(count-1));
  let i=min(count-2,i32(floor(u)));
  return ProbeLine(vec3f(x,y,start+6.*f32(i)),index+i,u-f32(i));
}
fn region(p:vec3f)->ProbeLine{
  if(p.x< -14.33){return probeRow(-17.23,3.46,-15.,6,20,p.z);}
  if(p.x< -9.49){return ProbeLine(vec3f(-11.58,2.426,sign(p.z)*17.),select(29,30,p.z>0.),0.);}
  if(p.x>9.42){return probeRow(12.035,1.42,-6.,3,26,p.z);}
  if(p.z< -30.){return probeRow(-.297,.483,-49.5,4,31,p.z);}
  if(p.x> -3.461&&p.x<-.51&&p.z>=-6.769&&p.z<11.2&&p.y<2.77){
    return probeRow(-1.91,1.228,-4.,3,35,p.z);
  }
  if(abs(p.x)<3.54&&p.z>11.2){return probeRow(1.806,.721,14.,3,38,p.z);}
  return probeRow(sign(p.x)*6.07,1.54,-27.,10,select(0,10,p.x>0.),p.z);
}
// Intersect the room once in world space. A neighbouring capture must see
// the same wall point, even when the point is twenty metres down the line.
fn roomSpan(p:vec3f,r:vec3f,line:ProbeLine)->f32{
  let id=line.address;
  var lo=vec3f(-9.43,-1.13,-30.);
  var hi=vec3f(9.43,7.27,30.);
  if(id<20){
    if(p.x< -3.49){hi.x= -3.48;}else if(p.x>3.49){lo.x=3.48;}
    if(abs(p.x)>3.53){lo.y= -.03;}
  }else if(id<26){
    lo=vec3f(-20.,1.98,-19.);
    hi=vec3f(-14.35,5.21,19.);
  }else if(id<29){
    lo=vec3f(9.38,-.01,-10.11);
    hi=vec3f(14.81,3.23,8.52);
  }else if(id<31){
    lo=vec3f(-14.5,0.,line.p.z-1.86);
    hi=vec3f(-9.37,5.3,line.p.z+1.86);
  }else if(id<35){
    lo=vec3f(-3.89,-1.11,-52.52);
    hi=vec3f(3.89,3.8,-28.);
  }else if(id<38){
    lo=vec3f(-3.47,0.,-6.64);
    hi=vec3f(-.51,2.52,11.06);
  }else{
    lo=vec3f(-3.49,-1.11,11.2);
    hi=vec3f(3.44,4.,31.);
  }
  let positive=r>vec3f(0);
  let d=select(p-lo,hi-p,positive)/max(abs(r),vec3f(.00001));
  return clamp(min(d.x,min(d.y,d.z)),.06,37.);
}
fn radialEstimate(hitPoint:vec3f,r:vec3f,anchor:vec3f,i:i32)->f32{
  let delta=hitPoint-anchor;
  let dir=normalize(delta);
  let a=textureSampleLevel(reflectedField,linearClamp,oct(dir),i,1.05).a;
  let depth=48.*square(sat((a-.067)/.933));
  return dot(dir*depth-delta,r);
}
fn tracedField(hitPoint:vec3f,anchor:vec3f,i:i32,blur:f32)->vec3f{
  let ray=normalize(hitPoint-anchor);
  let count=i32(textureNumLayers(reflectedField))/3;
  let terminal=F.vapor.w<=exp2(-4.875)+.000001;
  let slot=select(select(i,i+count,F.key.z>=1.),i+2*count,terminal);
  let record=textureSampleLevel(reflectedField,linearClamp,oct(ray),slot,blur);
  var light=square3(square3(record.rgb))*36.;
  if(!terminal&&F.key.z>.0&&F.key.z<1.){
    let backup=textureSampleLevel(reflectedField,linearClamp,oct(ray),i+count,blur).rgb;
    light=mix(light,square3(square3(backup))*36.,F.key.z);
  }
  if(!terminal&&F.vapor.w<.999){
    // The third set captures the actual terminal supply, including the
    // red escape lamps and six fires. Interpolate the measured difference
    // in radiance, keeping the fire and skylight in the same parallax frame.
    let dark=textureSampleLevel(reflectedField,linearClamp,oct(ray),i+2*count,blur).rgb;
    let reserve=square3(square3(dark))*36.;
    let floorLight=exp2(-4.875);
    let sunlight=sat((F.vapor.w-floorLight)/(1.-floorLight));
    light=mix(reserve,light,sunlight);
  }
  if(F.switchboard.x>0.&&lum(light)>.81){
    // The off-screen fallback was captured before the glass broke. Use
    // its radial depth to suppress bright ghosts at the failed fixture.
    let tHit=48.*square(sat((record.a-.067)/.933));
    let samplePoint=anchor+ray*tHit;
    for(var j=0u;j<u32(F.switchboard.x);j++){
      let f=F.failures[j];
      let q=lampOffset(f,samplePoint);
      let size=f.center.w+.071+min(.42,tHit*.026);
      light*=mix(max(.028,lampRemainder(f)),1.,smoothstep(.267,1.,dot(q,q)/square(size)));
    }
  }
  return light;
}
fn square3(c:vec3f)->vec3f{return c*c;}
fn specularField(p:vec3f,r:vec3f,rough:f32)->vec3f{
  let line=region(p);
  let blur=clamp(7.21+log2(max(.005,rough*rough)),.13,7.81);
  let length=roomSpan(p,r,line);
  var hitPoint=p+length*r;
  let other=line.p+vec3f(0,0,6);
  let weight=smoothstep(.0,1.,line.t);
  // Glossy surfaces need parallax correction for objects in front of the
  // room shell. A broad specular lobe hides the difference. The tunnel's
  // end wall and glazed doors are already matched by the analytic planes.
  if(rough<.41 && (line.address<31 || line.address>=35)){
    let a=radialEstimate(hitPoint,r,line.p,line.address);
    var shift=a;
    if(weight>.001){
      let b=radialEstimate(hitPoint,r,other,line.address+1);
      shift=mix(a,b,weight);
    }
    hitPoint+=r*clamp(shift,-.69*length,.23*length)*(.91*(1.-smoothstep(.275,.41,rough)));
  }
  let cold=tracedField(hitPoint,line.p,line.address,blur);
  if(weight<.001){return cold;}
  let warm=tracedField(hitPoint,other,line.address+1,blur);
  return mix(cold,warm,weight);
}
