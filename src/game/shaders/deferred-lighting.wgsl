@group(2) @binding(0) var depthTex:texture_depth_2d;
@group(2) @binding(1) var paintTex:texture_2d<f32>;
@group(2) @binding(2) var normalTex:texture_2d<u32>;
@group(2) @binding(3) var bounceTex:texture_2d<u32>;

// Distance between the finite light ray and each finite bone. A bound on
// the whole pose rejects most rays. Take the union within a character so
// adjacent segments of the same leg can't double-darken the knee.
fn penumbra(p:vec3f,l:vec3f,len:f32,mask:vec2u)->f32{
  var visibility=1.;
  var bits=mask;
  while(any(bits!=vec2u(0))){
    let id=pop(&bits);
    let b=contacts.bounds[id];
    let offset=b.xyz-p;
    let dist2=dot(offset,offset);
    let t=clamp(dot(offset,l),0.,len);
    let miss=offset-t*l;
    if(dist2>21.||dot(miss,miss)>square(b.w+.147*t)){continue;}
    var occlusion=0.;
    for(var j=0u;j<12u;j++){
      let c=contacts.limbs[id*12u+j];
      let a=c.base.xyz-p;
      let axis=c.axis.xyz;
      let u=dot(l,axis);
      let h=sat((dot(a,l)*u-dot(a,axis))*c.axis.w/max(.0001,1.-u*u*c.axis.w));
      let q=a+axis*h;
      let d=dot(l,q);
      if(d<0.||d>=len){continue;}
      let w=length(q-l*d);
      let r=c.base.w;
      let spread=.015+.095*d;
      let coverage=(1.-smoothstep(r-spread,r+spread,w))*min(1.,1.97*r/spread);
      occlusion=max(occlusion,coverage);
    }
    visibility*=1.-occlusion*.865*(1.-smoothstep(14.,21.,dist2));
  }
  return visibility;
}
fn poweredCoach(p:vec3f,n:vec3f,v:vec3f,f0:vec3f,diffuse:vec3f,rough:f32,hand:bool)->vec3f{
  var result=vec3f(0.);
  let center=F.train.x;
  let shift=p.z-F.train.y;
  let delta=p.x-center;
  if(p.z>F.train.z&&p.z<F.train.z+51.){
    let radiance=frontRadiance(p);
    if(radiance.x>.0001){
      let L=normalize(vec3f(center+.938*sign(delta),.469,F.train.z+.151)-p);
      let shadow=railVisibility(p+n*.012);
      let spread=.137/(.753+abs(p.z-F.train.z));
      result+=radiance*(shadow*ggx(n,v,L,rough,f0,diffuse,spread)+diffuse*.017);
    }
  }
  if(abs(shift)<27.7&&abs(delta)<8.46){
    let indoors=carInterior(p);
    let cut=1.-smoothstep(22.5,26.5,abs(shift));
    let ring=panelLocal(p.z);
    let glow=coachHue(p.z);
    let x=select(-1.,1.,delta>0.);
    if(indoors>.01){
      let L=vec3f(x*.677-delta,2.13-p.y,-clamp(ring*.232,-.54,.54));
      let diffuseLight=.041+sat(n.y*.11+.12);
      result+=indoors*glow*(diffuse*diffuseLight+ggx(n,v,normalize(L),rough,f0,diffuse,.314)*.566/(.647+dot(L,L)));
    }
    let exit=vec3f(x*1.221-delta,1.966-p.y,-ring);
    let d=dot(exit,exit);
    let entry=smoothstep(.94,1.57,abs(delta))*(1.-smoothstep(1.02,2.36,abs(ring)));
    let leak=glow*(.232+1.94*F.crossing.x)*entry;
    let strobe=vec3f(3.61,.186,.035)*F.crossing.z+vec3f(.6,1.3,2.86)*powerArc(p.z);
    result+=cut*(leak+strobe)*(.078*diffuse+ggx(n,v,normalize(exit),rough,f0,diffuse,.248))/(.52+d);
    let red=vec3f(x*.95-delta,.364-p.y,-23.05-shift);
    let tail=dot(red,red);
    result+=vec3f(3.88,.075,.012)*ggx(n,v,normalize(red),rough,f0,diffuse,.17)*(1.-smoothstep(2.,19.,tail))/(.25+tail);
  }
  return result*select(1.,.51,hand);
}

fn incidentHazard(p:vec3f,n:vec3f,v:vec3f,f0:vec3f,diffuse:vec3f,rough:f32)->vec3f{
  var output=vec3f(0.);
  for(var i=0u;i<u32(F.transit.x);i++){
    let zone=F.hazards[i];
    let kind=zone.pressure.x;
    let base=zone.center.xyz;
    if(kind==0.&&zone.pressure.w<.001){continue;}
    let relative=base-p;
    if(dot(relative,relative)>88.){continue;}
    var light=vec3f(.894,4.62,9.13)*(zone.pressure.z+zone.pressure.w);
    var L=relative+vec3f(.84*sign(base.x),1.884,0.);
    if(kind==1.){
      light=conflagration(zone);
      L=relative+vec3f(.12*sin(F.time.x*12.),.84,.17*sin(F.time.x*9.26));
    }
    let d=dot(L,L);
    output+=light*(.066*diffuse+ggx(n,v,normalize(L),rough,f0,diffuse,.273))*square(sat(1.-d/86.))/(d+.351);
  }
  return output;
}
@fragment fn lighting(vtx:FullVertex)->@location(0) vec4f {
  let xy=vec2i(vtx.pixel.xy);
  let z=readZ(depthTex,xy);
  let uv=vtx.uv;
  if(z<.000007){
    let d=normalize(position(uv,0.)-F.eye.xyz);
    return vec4f(street(d)*F.vapor.w*outdoorTint(F.vapor.w),0);
  }
  let paint=textureLoad(paintTex,xy,0);
  let surf=textureLoad(normalTex,xy,0).x;
  let tagged=textureLoad(bounceTex,xy,0).x;
  let indirect=select(tagged,emissionTag(tagged),F.screen.y>.5&&isMoving(surf)&&hasMotion(tagged));
  let incoming=unpackLight(indirect);
  let hand=z>1.;
  let moving=isMoving(surf);
  let p=select(position(uv,z),handPos(uv,z),hand);
  let n=surfaceNormal(surf);
  let v=normalize(F.eye.xyz-p);
  let facing=sat(dot(n,v));
  let r=reflect(-v,n);
  let px=dpdx(n);
  let py=dpdy(n);
  // Long axis of the screen-space normal ellipse. The cross term matters
  // on diagonal chips, curved rails, worn edges and thin cable runs.
  let xx=dot(px,px);
  let yy=dot(py,py);
  let crossSlope=dot(px,py);
  let pixelSlope=.5*(xx+yy+sqrt(square(xx-yy)+4.*crossSlope*crossSlope));
  // Subpixel hair, broken paint and wet folds shimmer when their shading
  // normals flip at a silhouette. Increase the lobe width in proportion to
  // the normal footprint, including across skinned triangle boundaries.
  let footprint=1.+.54*square(1.-facing);
  let variance=min(.083,.071*pixelSlope*footprint);
  let measure=select(select(.236,.572,moving),.146,hand);
  let rough=min(1.,sqrt(sqrt(square(square(paint.w))+variance*measure)));

  let metal=surfaceMetal(surf);
  let f0=mix(vec3f(.041),paint.rgb,metal);
  let diffuse=paint.rgb*(1.-metal*.92);
  let P=probeUV(p+n*.086);
  let skin=(indirect>>31u)!=0u;
  let ao=incoming.a;
  var li=incoming.rgb;
  var color=vec3f(0);
  if(moving){
    li=sh(P,n)*F.sky.w;
    color+=incoming.rgb;
  }
  let env=max(sampleField(P,0.),vec3f(.001));
  if(!moving){
    // Retain fine crevice occlusion and the sharp chart boundaries. Transfer
    // the local RGB change from the independent bounce solution at this point.
    let original=textureSampleLevel(probes,linearClamp,vec3f(P.xy,(5.+P.z)/6.),0.).rgb;
    li*=clamp((env+.003)/(max(vec3f(0.),original)+.003),vec3f(.038),vec3f(2.94));
  }
  let fill=vec3f(.0031,.0051,.0078);
  let irradiance=li*1.35+fill*ao;
  let bounce=paint.rgb*irradiance*(1.-metal*.67)*mix(.77,1.,ao);
  let fresnel=f0+(max(vec3f(1.-rough),f0)-f0)*pow5(1.-facing);
  color+=env*fresnel*(.43+.377*r.y)*ao*smoothstep(0.,.143,facing);
  let fineFilter=F.lamp.w>.86||hand||dot(F.eye.xyz-p,F.eye.xyz-p)<81.;
  var visible=shadowOfSun(p+n*.017,fineFilter);
  if(hand&&visible>.0){visible*=toolVisibility(equipmentSun,F.equipment*vec4f(p+n*.0012,1),.719);}
  let sky=F.energy.rgb*visible*F.energy.w*.84*outdoorTint(F.vapor.w);
  if(dot(n,F.sun.xyz)>0.){
    color+=ggx(n,v,F.sun.xyz,rough,f0,diffuse,.019)*sky;
  }
  if(skin){
    let wrap=sat((dot(n,F.sun.xyz)+.36)*.736)-.736*sat(dot(n,F.sun.xyz));
    color+=wrap*vec3f(.682,.316,.171)*sky*diffuse;
  }
  let sheet=indirect==newsprintLight;
  var through=vec3f(0.);
  if(sheet){
    // Ink absorbs more than the wood pulp. For first-order SH, the
    // opposite hemisphere is twice the DC term minus the lit face.
    through=diffuse*vec3f(.198,.174,.138)*smoothstep(.017,.314,lum(diffuse));
    let reverse=max(vec3f(0.),2.*env*F.sky.w-li);
    color+=through*(reverse+sky*sat(-dot(n,F.sun.xyz)));
  }
  let cell=lightCell(p);
  let actors=contacts.cells[cell];
  let offset=cell*24u;
  let count=grid[offset];
  var direct=vec3f(0);
  var strongest=0.;
  var bestDir=vec3f(0);
  var keyLight=vec3f(0);
  for(var j=0u;j<count;j++){
    let i=grid[offset+j+1u];
    let l=lights[i];
    let L=l.pos.xyz-p;
    let d2=dot(L,L);
    if(d2>=l.pos.w*l.pos.w){continue;}
    if(l.circuit.y>.5){
      // Bounced light is already updated in the SH field. Only a short arc
      // at the failed fixture contributes any direct light.
      let attenuation=square(1.-d2/square(l.pos.w))/(1.4+.84*d2);
      let age=F.time.x-l.circuit.z;
      if(age<.108){
        let arc=vec3f(3.61,5.63,9.74)*exp(-age*37.);
        direct+=arc*diffuse*sat(dot(n,normalize(L)))*attenuation;
      }
      continue;
    }
    if(!sheet&&dot(n,L)<-length(l.axis.xyz)){continue;}
    let d=sqrt(max(d2,.00001));
    let shadow=visibility(oct(-L/d),i,d,l.pos.w);
    if(shadow<.001){continue;}
    var factor=square(1.-d2/square(l.pos.w))/(d2+.116+square(l.energy.w));
    if(l.axis.w==1.){factor*=flicker(F.eye.w);}
    if(l.axis.w==2.){factor*=.89+.11*sin(F.eye.w*3.79);}
    if(l.circuit.w>0.){factor*=l.circuit.w;}
    else if(l.axis.w==3.){factor*=.84+.25*noise(vec2f(f32(i),F.eye.w*14.))+.16*sin(.51*f32(i)+F.eye.w*8.371);}
    // Closest point on a linear luminaire to the reflected view ray.
    let axis=l.axis.xyz;
    let a=dot(axis,r);
    let along=clamp((dot(L,r)*a-dot(axis,L))/max(.0001,dot(axis,axis)-a*a),-1.,1.);
    let specL=normalize(L+axis*along);
    let edge=L+axis*clamp(-dot(L,axis)/max(.0001,dot(axis,axis)),-1.,1.);
    let cosL=dot(n,normalize(edge));
    var lambert=diffuse*.955*sat(cosL);
    if(sheet){lambert+=through*sat(-cosL);}
    if(skin){
      let scatter=sat((cosL+.39)*.719)-.719*sat(cosL);
      lambert+=vec3f(.717,.321,.197)*diffuse*scatter;
    }
    if(hand&&i32(i)==i32(F.key.x)){
      factor*=toolVisibility(equipmentKey,F.secondary*vec4f(p+n*.0018,1),1.46);
    }
    let spec=ggx(n,v,specL,rough,f0,vec3f(0),.5*l.energy.w/max(.028,d));
    if(F.train.w>0.&&abs(p.z-F.train.y)<36.){factor*=railOcclusion(p,l.pos.xyz);}
    let energy=l.energy.rgb*factor*shadow*circuit(l.circuit.x);
    let lit=(lambert+spec)*energy;
    direct+=lit;
    let brightness=lum(energy);
    if(brightness>strongest){strongest=brightness;bestDir=L;keyLight=lit;}
  }
  if(!moving&&strongest>.015&&any(actors!=vec2u(0))){
    let block=1.-penumbra(p,normalize(bestDir),length(bestDir),actors);
    direct-=keyLight*block*smoothstep(.015,.06,strongest);
  }
  color+=bounce+direct;
  if(F.paths.y>.5){
    color+=diffuse*scattered(p+n*.395,n,false)*ao*F.sky.w;
  }
  if(F.train.w>0.){color+=poweredCoach(p,n,v,f0,diffuse,rough,hand);}
  if(F.transit.x>0.){color+=incidentHazard(p,n,v,f0,diffuse,rough);}
  if(F.crossing.z>0.&&abs(p.x-3.66)<3.2){
    let k=round((p.z+27.3)/12.28);
    let d=vec3f(3.66-p.x,.089-p.y,k*12.28-27.3-p.z);
    color+=vec3f(1.69,.089,.012)*F.crossing.z*diffuse*max(.14,dot(n,normalize(d)))*square(sat(1.-dot(d,d)*.22))/(.36+dot(d,d));
  }
  if(F.sun.w>.5){
    if(!hand){
      var flash=beam(p,false);
      if(flash.b>.0001){
        let lampL=normalize(F.lamp.xyz-p);
        let lit=torchVisibility(p+n*.013);
        var spread=.017;
        var reflectance=f0;
        // Zero emission with exponent one comes from the live infected.
        // Broaden the lamp reflection and limit its core inside three metres.
        if(moving&&(indirect&0x03ffffffu)==(1u<<21u)){
          let d=p-F.eye.xyz;
          // The torch catches a face well before the attacker is in reach.
          // Keep the broad lobe through the approach, including the first
          // step onto the platform. Thin hair cards retain the shorter fade.
          let near=1.-smoothstep(.81,select(10.24,41.,skin),dot(d,d));
          let dry=smoothstep(.35,.67,rough);
          let strength=near*select(.9,.53+.47*dry,skin);
          spread+=strength*(.053+.166*dry);
          reflectance*=1.-strength*(.11+.28*dry);
          flash/=1.+strength*(.05+.19*flash.b);
          if(skin){
            // Soften the hot centre of the lamp as the face fills the shot.
            flash/=1.+near*(.123+.335*flash.b);
            flash*=1.-vec3f(.0,.051,.092)*dry*near;
            // Restore a little red through the shaded cheek and ear edges.
            let wrap=sat((dot(n,lampL)+.39)*.719)-.719*sat(dot(n,lampL));
            color+=diffuse*flash*near*ao*(.016+lit*wrap*vec3f(.29,.084,.043));
          }
        }
        color+=flash*ggx(n,v,lampL,rough,reflectance,diffuse,spread)*lit;
        color+=diffuse*flash*.016*ao;
      }
    }else{
      color+=ggx(n,v,normalize(F.camera[1].xyz-F.camera[0].xyz*.45),rough,f0,diffuse,.258)*vec3f(.232,.28,.333);
    }
  }
  for(var i=0u;i<2u;i++){
    let b=F.fuse[i];
    if(b.w>.001){
      let d=b.xyz-p;
      let shade=signalVisibility(i32(i),d-n*.026);
      let lumens=vec3f(6.39,.297,.091)*b.w/(.531+dot(d,d))*select(1.,.276,hand);
      var beamLight=lumens*shade*(1.-smoothstep(8.,11.,length(d)));
      if(!moving&&shade>.02&&dot(d,d)<29.){beamLight*=penumbra(p,normalize(d),length(d),actors);}
      color+=ggx(n,v,normalize(d),rough,f0,diffuse,.13)*beamLight;
      color+=lumens*diffuse*(.026+.074*shade)*ao;
    }
  }
  if(F.burst.w>=0.&&F.burst.w<.91){
    let shade=signalVisibility(2,F.burst.xyz-p-n*.026);
    let light=flareRadiance(p)*select(1.,.55,hand)*(.125+.875*shade)*select(occludedAir(2u,F.burst.xyz-p),1.,hand||moving);
    let L=normalize(F.burst.xyz+vec3f(0.,.846*F.burst.w,0.)-p);
    color+=light*(ggx(n,v,L,rough,f0,diffuse,.24)+diffuse*.13*ao);
  }
  if(F.flash.w>.002){
    let d=F.flash.xyz-p;
    // The top rail and front post shield the rear of the sight from
    // the direct flash. Preserve the spill on the fore-end and hands.
    let hood=F.effects.w*smoothstep(.15,.43,length(d));
    let power=F.flash.w*select(1.,mix(.165,.049,hood),hand)*vec3f(8.42,3.55,.873)/(.339+dot(d,d));
    let shade=select(occludedAir(3u,d),1.,hand||moving);
    let highlight=ggx(n,v,normalize(d),rough,f0,diffuse,.29)*power*shade;
    color+=select(highlight,highlight/(1.+highlight*(.43+.75*hood)),hand);
  }
  if(F.time.w==1.){return vec4f(paint.rgb,1);}
  if(F.time.w==2.){return vec4f(li*paint.rgb*3.,1);}
  if(F.time.w==3.){return vec4f(n*.5+.5,1);}
  return vec4f(clamp(color,vec3f(0),vec3f(80)),select(1.,0.,hand));
}
