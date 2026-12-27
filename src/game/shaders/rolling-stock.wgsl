// Each part is an independently moving material surface. The fourth column
// stores the optional property group and its control value after the transform.
struct MatrixPart { transform:mat4x4f, state:vec4f }
@group(2) @binding(0) var<storage,read> carParts:array<MatrixPart>;
@group(2) @binding(1) var carInk:texture_2d<f32>;
@group(2) @binding(2) var passengers:texture_2d<f32>;
@group(2) @binding(3) var ledMatrix:texture_2d<f32>;
struct Stock {
  @location(0) p:vec3f,
  @location(1) n:vec2f,
  @location(2) uv:vec2f,
  @location(3) color:vec4f
}

// Head joints after the passenger generator has posed the nine bodies.
// Both resolutions use these pivots, including in the shadow projections.
const riderHead=array<vec3f,9>(
  vec3f(-.041,1.509,.156),vec3f(-.016,1.520,.157),vec3f(.038,1.435,.252),
  vec3f(.029,1.406,.161),vec3f(0.,1.356,.131),vec3f(-.006,1.394,.200),
  vec3f(.031,1.720,.029),vec3f(.041,1.759,.120),vec3f(-.036,1.734,.059));
fn neckTurn(q:vec3f,s:vec2f,c:vec2f)->vec3f {
  let z=q.z*c.x-q.x*s.x;
  return vec3f(q.x*c.x+q.z*s.x,q.y*c.y-z*s.y,z*c.y+q.y*s.y);
}
// Shoulder and elbow in the posed mesh's sagittal plane, left then
// right per passenger. The idle and withdraw poses use the same joints.
const riderArm=array<vec4f,18>(
  vec4f(1.362,.058,1.382,.293),vec4f(1.330,.086,1.082,.053),
  vec4f(1.364,.076,1.163,.211),vec4f(1.349,.075,1.451,.296),
  vec4f(1.281,.112,1.046,.104),vec4f(1.274,.200,1.213,.440),
  vec4f(1.235,.099,1.057,.218),vec4f(1.271,.054,1.192,.264),
  vec4f(1.239,-.005,1.262,.227),vec4f(1.191,.090,1.064,.256),
  vec4f(1.258,.092,1.306,.325),vec4f(1.239,.109,1.050,.204),
  vec4f(1.487,.035,1.345,.271),vec4f(1.578,-.127,1.452,.141),
  vec4f(1.547,.064,1.297,.204),vec4f(1.582,.034,1.547,.291),
  vec4f(1.585,-.081,1.588,.217),vec4f(1.509,.042,1.291,.216));
const riderWrist=array<vec2f,18>(
  vec2f(1.481,.527),vec2f(1.028,.231),vec2f(1.136,.446),vec2f(1.614,.491),
  vec2f(.800,.149),vec2f(1.275,.673),vec2f(1.037,.454),vec2f(1.266,.496),
  vec2f(1.363,.452),vec2f(1.022,.494),vec2f(1.428,.538),vec2f(1.049,.446),
  vec2f(1.575,.386),vec2f(1.413,.462),vec2f(1.321,.491),vec2f(1.741,.537),
  vec2f(1.686,.525),vec2f(1.357,.509));
fn armMotion(p:vec2f,n:vec2f,part:MatrixPart,weights:vec2f,t:f32,push:f32)->vec4f {
  let side=sign(weights.x);
  let i=min(8u,u32(part.state.w))*2u+u32(side<0.);
  let pivots=riderArm[i];
  let shoulder=pivots.xy;
  let elbow=pivots.zw;
  let arm=elbow-shoulder;
  // As the shoulder swings away from the threshold the leading hand
  // breaks contact first. Keep a separate rhythm in each sleeve.
  let facing=part.transform[2].z;
  let opening=smoothstep(.16,.641,abs(facing))*smoothstep(.026,.427,F.crossing.x);
  let lead=side*sign(part.transform[3].x-F.train.x)*sign(facing);
  let time=t*.77+side*1.21+part.state.y*.513;
  let pull=smoothstep(-.48,.94,sin(time))*(1.-.84*push);
  let reach=mix(.422*pull, .603+.122*lead+.384*sin(1.44*time), opening);
  let cover=2.*fract(part.state.w);
  let travel=mix(reach,1.013+.08*sin(time*.41),cover);
  let swing=travel*clamp((arm.y+.31)*3.66,0.,1.);
  let flex=swing*clamp(.12-1.37*arm.y,-.09,.418);
  // A low hand has to lift clear of the rising knee. Fold that elbow
  // against the chest while the higher hand protects the face.
  let hanging=i==4u;
  let low=select(cover*smoothstep(.065,.348,shoulder.x-riderWrist[i].x),
    smoothstep(.30,1.,cover),hanging);
  var angles=mix(vec3f(.974*swing,flex,flex-.722*smoothstep(.035,.791,swing)),
    vec3f(-.203,-1.074,-.948),low);
  var guard=0.;
  if(hanging){
    // The long hanging arm swings back past the upright as the door opens.
    // Let the body turn clear of the rail before the forearm folds in.
    let clear=smoothstep(.45,.69,-facing)*smoothstep(.24,.81,F.crossing.x);
    angles+=vec3f(.49*mix(clear,1.,low));
  }else if(i==8u&&cover>0.){
    // Clear the neighboring shoulder as the hand comes off the pane.
    // The wrist straightens before the elbow tucks beside the temple.
    let along=part.transform[3].z-F.train.y;
    let car=along-15.36*round(along/15.36);
    let jamb=(car-5.22*round(car/5.22))*sign(part.transform[3].x-F.train.x);
    let outside=smoothstep(.15,.33,jamb)*(1.-smoothstep(.9,1.19,jamb));
    let lift=outside*smoothstep(0.,.038,cover);
    angles.z=mix(angles.z,angles.y+.26,lift);
    angles.y-=.42*lift;
    guard=outside*smoothstep(0.,.815,cover);
    angles=mix(angles,vec3f(-.04,-2.146,-1.756),guard);
  }else if(i==9u){
    // The short reaching arm folds beside the head above the rising knee.
    angles=mix(angles,vec3f(-1.25,-2.84,-2.55),cover);
  }
  let s=sin(angles);
  let c=cos(angles)-1.;
  let upper=mat2x2f(c.x,s.x,-s.x,c.x);
  let lower=mat2x2f(c.y,s.y,-s.y,c.y);
  let palm=mat2x2f(c.z,s.z,-s.z,c.z);
  let forearm=select(weights.y,1.,weights.y<0.);
  var tip=vec2f(0.);
  var skin=upper*(abs(weights.x)-forearm)+lower*forearm;
  if(guard>0.&&forearm>0.&&forearm<1.){
    // A linear blend shrinks the elbow at deep flexion. Restore part of
    // the lost radius in the joint's plane for both positions and normals.
    let axis=skin[0]+vec2f(1.,0.);
    let amount=.65*guard*(inverseSqrt(max(.12,dot(axis,axis)))-1.);
    skin+=mat2x2f(axis,vec2f(-axis.y,axis.x))*amount;
    // Round the point behind the elbow as the two segments fold together.
    let q=p-elbow;
    let cap=(1.-smoothstep(-.014,.002,q.x))*smoothstep(-.018,-.005,q.y)
      *(1.-smoothstep(.011,.026,q.y));
    tip=guard*cap*vec2f(.0077*smoothstep(-.006,.007,q.y),-.014);
  }
  let release=(palm-lower)*max(0.,-weights.y);
  let shoulderDraw=vec2f(0.,.048*guard);
  let delta=skin*(p-elbow)+(upper*arm-shoulderDraw)*abs(weights.x)+release*(p-riderWrist[i]);
  return vec4f(delta+tip,(skin+release)*n);
}
// Rotate each segment about the end of the last one, keeping both feet
// on the deck. Blending just at the joints keeps the thighs full in profile.
fn crouch(v:f32,p:vec2f,n:vec2f,arm:f32,hip:f32,cover:f32)->vec4f {
  let knee=hip*.534;
  let ankle=.112;
  let angle=vec3f(.618,-1.331,.394)*cover;
  let c=cos(angle);
  let s=sin(angle);
  let shin=mat2x2f(c.x,s.x,-s.x,c.x);
  let thigh=mat2x2f(c.y,s.y,-s.y,c.y);
  let torso=mat2x2f(c.z,s.z,-s.z,c.z);
  let heel=vec2f(ankle,0.);
  let leg=heel+shin[0]*(knee-ankle);
  let seat=leg+thigh[0]*(hip-knee);
  let a=vec4f(heel+shin*(p-heel),shin*n);
  let b=vec4f(leg+thigh*(p-vec2f(knee,0.)),thigh*n);
  let d=vec4f(seat+torso*(p-vec2f(hip,0.)),torso*n);
  let lower=mix(vec4f(p,n),a,smoothstep(.055,.20,v));
  let upper=mix(lower,b,smoothstep(knee-.104,knee+.104,v));
  return mix(upper,d,max(arm,smoothstep(hip-.137,hip+.084,v)));
}
struct PartVertex { p:vec3f, n:vec3f }
fn panelDepth(world:vec3f)->f32{
  // The sash is in front of the fixed glass as seen from the saloon.
  // Follow its pocket, leaving a small clearance at beads and mullions.
  let along=world.z-F.train.y;
  let z=abs(along-15.36*clamp(round(along/15.36),-1.,1.));
  let d=min(z,abs(z-5.22));
  let leaf=abs(d-(.345+.682*F.crossing.x));
  let sash=min(.231-leaf,.47-abs(world.y-1.411));
  let framed=1.178+.049*smoothstep(.018,.073,sash);
  let fixed=select(.822-abs(d-1.705),.545-abs(z-6.648),z>5.91);
  let clear=min(fixed,.492-abs(world.y-1.414));
  let side=1.157+.117*smoothstep(.02,.117,clear);
  let depth=mix(framed,min(side,mix(framed,1.274,smoothstep(.346,.427,leaf))),
    smoothstep(.59,.667,d));
  return depth-.011*sat(F.crossing.y/28.);
}
fn partVertex(v:vec3f,surface:vec3f,uv:vec2f,part:MatrixPart)->PartVertex {
  var p=v;
  var n=surface;
  if(part.state.x==2.){
    // Allow the passengers behind each pane to lean, hammer and stumble
    // independently. Feet remain planted in the train's coordinate system.
    let seed=part.state.y;
    let t=F.time.x*(2.98+1.61*fract(seed*10.02))+seed;
    let cover=2.*fract(part.state.w);
    let push=smoothstep(.61,1.,sin(t*1.432+.75))*(1.-cover);
    let weights=floor(uv*.5)/255.;
    if(weights.x!=0.){
      let motion=armMotion(v.yz,n.yz,part,weights,t,push);
      p+=vec3f(0.,motion.x,motion.y-.012*abs(weights.x));
      n+=vec3f(0.,motion.zw);
    }
    let flinch=part.state.z;
    let i=min(8u,u32(part.state.w));
    let q=v-riderHead[i];
    // Blend along the pitched neck. The radius excludes raised hands and
    // the slope lets the chin turn with the head when a rider leans forward.
    let thick=i>=6u;
    let radius=dot(q.xz,q.xz)*select(1.,.611,thick);
    let joint=smoothstep(-.157,-.053,q.y+q.z*select(.64,.46,thick))*
      (1.-smoothstep(.021,.043,radius));
    let top=mix(smoothstep(.29,1.59,v.y),1.,joint);
    let head=max(joint,smoothstep(1.351,1.68,v.y));
    let reach=max(0.,v.z-.162)*(1.-joint);
    let look=sin(t*.678+seed*1.93);
    let turn=vec2f((.239+.155*flinch)*look+.071*sin(t*1.87),
      .118*sin(t*1.143+seed)+.112*push-.063-.214*flinch+.269*cover);
    let s=sin(turn);
    let c=sqrt(1.-s*s);
    p+=joint*(neckTurn(q,s,c)-q);
    n=mix(n,neckTurn(n,s,c),joint);
    p.x+=top*(.052*sin(t)+.042*cos(t*.32));
    p.z+=top*(.163*push+.047*sin(t*.66)-.102)-reach*(1.-push)*.12-.028*joint;
    p.y+=top*(.024*cos(t*.93)-.046*push)+.052*reach*cos(t*2.754)-.009*joint;
    p.x+=head*.039*sin(t*1.24+seed)+reach*.11*sin(2.12*t);
    p.z-=flinch*(.19*head+.318*reach);
    p.y+=flinch*(.153*reach-.087*head);
    if(cover>0.){
      let bend=crouch(v.y,p.yz,n.yz,abs(weights.x),riderHead[i].y*.562,cover);
      p=vec3f(p.x,bend.xy);
      n=vec3f(n.x,bend.zw);
    }
  }
  if(part.state.x==4. && p.z>.28 && F.crossing.y>1.) {
    let dist=(part.transform[3].z-F.train.y);
    let air=sat(.78+(24.-abs(dist))*.13)*sat(F.crossing.y*.047);
    let edge=smoothstep(.28,.672,p.z);
    let fold=sin(F.time.x*16.+p.z*30.+p.x*15.);
    p.y+=air*edge*(.066+.056*fold);
    p.x+=air*edge*.041;
  }
  if(part.state.x==6.){
    // A travelling bend crosses the paper and dies against a diagonal
    // fold. Derivatives of the same curve keep its normals in phase.
    let seed=part.state.y;
    let t=F.time.x*(10.3+6.6*part.state.z)+seed;
    let x=v.x/.079;
    let z=v.z/.114;
    let phase=t+z*2.31+x*.88;
    let twist=.016*sin(seed*4.1+t*.31);
    let bow=.014*cos(t*.614+seed);
    let fold=x-.2*z-.12;
    let y=twist*x*z+bow*(z*z-.37)+.006*abs(fold)+.009*sin(phase);
    let dx=twist*z+.006*sign(fold)+.00792*cos(phase);
    let dz=twist*x+2.*bow*z-.0012*sign(fold)+.02079*cos(phase);
    // Damp both the bend and its derivative as each schedule settles.
    let lift=part.state.w;
    let sx=.76+.214*fract(seed*3.17);
    let sz=.647+.312*fract(seed*1.42);
    p=vec3f(v.x*sx,mix(.0014*abs(fold),y,lift),v.z*sz);
    n=normalize(vec3f(-dx*lift/(.079*sx),1.,-dz*lift/(.114*sz)));
  }
  var world=(part.transform*vec4f(p,1)).xyz;
  if(part.state.x==2. && part.state.w>=6. && fract(part.state.w)>0.){
    // Tuck the broad sleeves in as the passenger ducks beside the curved
    // armrest. Blend across the elbow so the hand and shoulder stay joined.
    let side=sign(part.transform[3].x-F.train.x);
    let reach=side*(world.x-F.train.x);
    let height=smoothstep(.284,.521,world.y)*(1.-smoothstep(.816,1.105,world.y));
    let seat=smoothstep(.396,.69,reach)*(1.-smoothstep(.828,1.07,reach));
    world.x-=side*.095*(2.*fract(part.state.w))*height*seat;
  }
  if(part.state.x==2. && abs(world.x-F.train.x)>1.12){
    // Compress the finger pads over the last two centimetres of reach.
    // Leave the wrist and the spaces between the fingers articulated.
    let x=world.x-F.train.x;
    let stop=panelDepth(world)-.022;
    let excess=max(0.,abs(x)-stop);
    world.x=F.train.x+sign(x)*(min(stop,abs(x))+.022*excess/(.022+excess));
  }
  return PartVertex(world,(part.transform*vec4f(n,0)).xyz);
}
@vertex fn rolling(v:Stock,@builtin(instance_index) idx:u32)->Surface {
  let part=carParts[idx];
  let pose=partVertex(v.p,unOct(v.n),v.uv,part);
  let p=pose.p;
  let n=normalize(pose.n);
  let uv=select(v.uv,v.uv-2.*floor(v.uv*.5),part.state.x==2.&&v.color.a>=.94);
  return Surface(F.vp*vec4f(p,1),p,n,uv,v.color.rgb,vec2f(-1,part.state.w),part.state,u32(round(v.color.a*255.)));
}
@vertex fn rollingTorch(@location(0) p:vec3f,@location(2) uv:vec2f,@builtin(instance_index) idx:u32)->@builtin(position) vec4f {
  return F.torchMatrix*vec4f(partVertex(p,vec3f(0.),uv,carParts[idx]).p,1);
}
@vertex fn rollingSun(@location(0) p:vec3f,@location(2) uv:vec2f,@builtin(instance_index) idx:u32)->@builtin(position) vec4f {
  return F.nearby*vec4f(partVertex(p,vec3f(0.),uv,carParts[idx]).p,1);
}
// Damage belongs to a specific door or shell. Search only the half-metre
// bay under this fragment. The strike carries the actual suspension offset,
// preventing a dent on a retracting door from printing on a fixed panel.
@group(2) @binding(4) var<storage,read> dents:array<vec4f>;
@group(2) @binding(5) var exposed:texture_2d<f32>;
fn enamel(v:Surface)->vec4f {
  let p=v.p-vec3f(0.,0.,v.lm.y);
  let frame=vec2u(dents[clamp(i32(floor(p.z*2.))+64,0,127)].xy);
  if(frame.y==0u){return vec4f(0.);}
  let n=normalize(v.n);
  let t=normalize(cross(select(vec3f(0,1,0),vec3f(0.,0.,1.),abs(n.y)>.82),n));
  let b=cross(n,t);
  let pitch=max(.00001,length(fwidth(p))*.47);
  var best=vec4f(0.);
  for(var i=frame.x;i<frame.x+frame.y;i++){
    let h=dents[i];
    let leaf=round(h.w);
    if(abs(leaf-v.gi.y)>.2){continue;}
    let raw=p-h.xyz;
    let d=dot(raw,n);
    if(abs(d)>.131){continue;}
    let lateral=raw-d*n;
    let r=h.w-leaf;
    if(dot(lateral,lateral)>r*r){continue;}
    let angle=fract(1000.*r);
    let delta=vec2f(dot(lateral,t),dot(lateral,b));
    let c=cos(6.283*angle);
    let s=sin(6.283*angle);
    let local=mat2x2f(c,s,-s,c)*delta/r;
    let tile=vec2f(floor(4.*angle),2.);
    let uv=(tile+.5+local*.5)*vec2f(.25,.125);
    let lod=clamp(log2(96.*pitch/r)-.363,0.,4.);
    let sample=textureSampleLevel(exposed,linearClamp,uv,lod).rgb;
    if(sample.b<.318){continue;}
    let lip=smoothstep(.262,.419,sample.b);
    if(lip+sample.r>best.z+best.x){best=vec4f(sample.rg,lip,angle);}
  }
  return best;
}
fn chipped(v:Surface,body:GBuffer)->GBuffer {
  let shell=enamel(v);
  if(shell.z<.08){return body;}
  let depth=smoothstep(.11,.82,shell.x);
  let edge=smoothstep(.38,.91,shell.y);
  let undercoat=mix(vec3f(.061,.036,.021),vec3f(.314,.251,.18),edge);
  let alloy=mix(undercoat*(.39+shell.y),vec3f(.0015),depth);
  let finish=mix(.59-.314*edge,.854,depth);
  let metal=mix(surfaceMetal(body.normal),mix(.47,.91,edge),shell.z);
  let coat=vec4f(alloy,finish);
  let normal=surfaceNormal(body.normal);
  return GBuffer(mix(body.paint,coat,shell.z),packCoach(normal,metal,v.gi),body.light);
}
@fragment fn metalBody(v:Surface,@builtin(front_facing) front:bool)->GBuffer {
  if(v.gi.x==6.){
    // Four front pages, with interior columns on the reverse. Keep the
    // headlines upright and change the cut for each piece of newsprint.
    let edition=floor(fract(v.gi.y*1.877)*4.);
    let columns=vec2f(1.-v.uv.x,.32+.68*v.uv.y);
    let print=select(columns,v.uv,front);
    let origin=vec2f(829.+305.*edition,945.);
    let size=vec2f(291.,386.);
    let uv=(origin+print*size)/2048.;
    let layer=i32(materials[v.id].channels.x);
    // Roll off the closely spaced columns near the sampling limit.
    // Some ink from the reverse shows through the unprinted margins.
    let body=smoothstep(.242,.314,print.y);
    let dx=dpdx(uv)*2048.;
    let dy=dpdy(uv)*2048.;
    let level=.5*log2(max(1.,max(dot(dx,dx),dot(dy,dy))));
    let blur=mix(level-.51,max(1.93,level+.475),body);
    let ink=textureSampleLevel(prints,linearWrap,uv,layer,min(blur,4.)).rgb;
    let back=(origin+select(v.uv,columns,front)*size)/2048.;
    let bleed=textureSampleLevel(prints,linearWrap,back,layer,min(level+.68,4.)).r;
    // The wear travels with the clipping. Keep the fibres shaded on both
    // sides of the diagonal fold while the softer corners flex.
    let fold=abs(2.*v.uv.x-.4*v.uv.y-.92);
    let stain=.891+.109*smoothstep(0.,.053,fold);
    let wear=(.87+.13*smoothstep(.023,.52,bleed))*(.95+.08*noise(v.uv*77.));
    let paper=ink*v.tint*stain*wear*select(.91,1.,front);
    let n=normalize(select(-v.n,v.n,front));
    return GBuffer(vec4f(paper,.83),packSurface(n,0.,true),newsprintLight);
  }
  if(v.id<230u){
    let paint=shadeStone(v,true);
    if(v.gi.x==1.&&F.transit.y>.5&&dents[0].z>.5){return chipped(v,paint);}
    return paint;
  }
  let normal=normalize(select(-v.n,v.n,front));
  var color=pow(max(v.tint,vec3f(0)),vec3f(2.2));
  var emit=vec3f(0);
  var rough=.23;
  if(v.id==237u) {
    let size=vec2f(textureDimensions(ledMatrix));
    let coord=v.uv*size;
    let on=textureSampleLevel(ledMatrix,linearClamp,v.uv,0.).r;
    let blur=smoothstep(.25,1.36,max(fwidth(coord.x),fwidth(coord.y)));
    let disk=1.-smoothstep(.275,.498,length(fract(coord)-.5));
    let dotMask=mix(disk,.616,blur);
    let lit=mix(textureLoad(ledMatrix,vec2u(clamp(coord,vec2f(0),size-1.)),0).r,on,blur);
    let old=noise(floor(coord)+v.gi.y*93.68);
    let damage=select(.096,.84+old*.27,old>.029);
    let pulse=mix(vec3f(5.48,2.01,.197),vec3f(6.2,.41,.024),v.gi.z);
    let glow=pulse*(lit*dotMask*damage+on*.094);
    let jacket=vec3f(.009,.012,.008)+vec3f(.012,.009,.003)*disk;
    return GBuffer(vec4f(jacket,.36),packSurface(normal,.094,true),packLight(glow,.79,false));
  }
  if(v.id==238u) {
    let uv=v.uv;
    let soil=textureSampleBias(passengers,linearClamp,fract(uv)*.212+vec2f(.264,.525),-.42).rgb;
    let fuzz=textureSampleBias(passengers,linearClamp,fract(uv)*.214+vec2f(.266,.017),-.36).rgb;
    let edgelight=pow5(1.-abs(dot(normalize(F.eye.xyz-v.p),normal)));
    let n=mappedNormal(normal,v.p,uv,(soil.rg-.213)*.55);
    let cloth=color*(.54+.25*soil.z+fuzz.g*1.782+edgelight*.39);
    return GBuffer(vec4f(cloth,.865),packSurface(n,.002,true),packLight(vec3f(0.),.777,false));
  }
  if(v.id<232u) {
    let d=vec2f(v.p.x+v.p.z-v.lm.y,v.p.y);
    let pigment=textureSampleBias(carInk,linearClamp,v.uv,-.47).rgb;
    let wear=sampleC(d*1.65,0).r;
    color*=pigment*(.558+1.04*wear);
    if(v.id==231u){
      emit=pigment*vec3f(6.4,5.6,3.)*(1.-.27*F.service.w);
    }
  } else if(v.id==233u) {
    let power=select(.008+9.*F.crossing.z,.012+6.2*v.gi.y,v.gi.x==3.);
    emit=color*power;
    color*=.36;
  } else if(v.id==234u) {
    let r=length(vec2f(abs(v.p.x-F.train.x)-.938,v.p.y-.455));
    color=vec3f(.82,.88,.92);
    emit=vec3f(1.,.913,.704)*F.train.w*(29.+156.*exp(-r*r*188.));
    rough=.087;
  } else if(v.id==235u) {
    color=vec3f(.76,.065,.03);
    emit=vec3f(19.,.32,.023);
  } else if(v.id==236u) {
    let blink=sin(floor(F.time.x*15.)+.719*round((v.p.z-v.lm.y)/3.1));
    emit=color*(4.2+3.6*smoothstep(-.93,-.41,blink))*(1.+2.*F.crossing.w);
  }
  return GBuffer(vec4f(color,rough),packCoach(normal,.14,v.gi),packLight(emit,.91,false));
}

// Only the passenger gear and hair use cutout alpha. Keep discard out of
// the carriage pipeline, so hardware can reject hidden enamel and interior
// fragments before running the material shader.
@fragment fn passengerBody(v:Surface,@builtin(front_facing) front:bool)->GBuffer {
  // The throat backing is an ordinary rubber material.
  if(v.id<240u){return shadeStone(v,true);}
  let normal=normalize(select(-v.n,v.n,front));
  let index=v.id-240u;
  // Seven full cells and two half cells. The eyes and hair reuse the
  // anatomy cell, with a sharper corneal highlight than the wet hair.
  let slot=select(min(index,7u),6u,index>=9u);
  var st=clamp(v.uv,vec2f(.002),vec2f(.998));
  if(index==7u||index==8u){st.y=.5*(st.y+f32(index-7u));}
  let uv=(vec2f(vec2u(slot&3u,slot>>2u))+st)*.25;
  let base=textureSampleBias(passengers,linearClamp,uv,-.81).rgb;
  let detail=pow(textureSampleBias(passengers,linearClamp,uv+vec2f(0.,.5),-.63).rgb,vec3f(.4545));
  let n=mappedNormal(normal,v.p,v.uv,(detail.xy*2.-1.)*.73);
  let cloth=index==1u||index==3u||index==8u;
  let skin=index==0u||index==2u||index==4u||index==7u;
  let eye=index==10u;
  if((index==9u&&detail.z<.212)||(index==5u&&detail.z<.326)){discard;}
  let dye=fract(v.gi.y*3.183);
  var coat=vec3f(.343,.75,1.18);
  if(dye>.19){coat=vec3f(1.82,.51,.392);}
  if(dye>.38){coat=vec3f(.473,.982,.721);}
  if(dye>.57){coat=vec3f(1.26,1.176,1.032);}
  if(dye>.81){coat=vec3f(1.46,.814,.341);}
  // Preserve the depot orange, dried blood and silver reflective strips.
  let clean=smoothstep(.56,.9,base.g/max(.001,base.r));
  let pale=mix(vec3f(.623,.348,.239),vec3f(1.38,1.21,1.054),fract(v.gi.y*4.376));
  let dyeing=select(select(vec3f(1.),pale,skin),mix(vec3f(1.11),coat,clean),cloth);
  let safety=select(vec3f(1.03,.49,.63),vec3f(1.168,1.317,.855),dye>.43);
  let trim=select(vec3f(1.),safety,index==3u&&base.r>1.89*base.g&&base.g>1.66*base.b);
  let tint=base*v.tint*dyeing*trim*(.91+.29*fract(v.gi.y));
  let weave=select(.025,.069,cloth);
  let incidence=dot(n,normalize(F.eye.xyz-v.p));
  let facing=smoothstep(.011,.232,incidence);
  let dermis=mix(.709,.537,smoothstep(.03,.35,incidence));
  let finish=select(select(.714,dermis,skin),.254,eye);
  let gloss=min(.962,filteredRoughness(finish+weave*(detail.z-.48),n));
  let fluorescent=vec3f(.166,.162,.14)*(.49+.51*n.y)*(1.-.59*F.service.w)*(.37+.63*facing);
  let cavity=smoothstep(.042,.373,lum(base));
  let bounce=tint*fluorescent*(.716+.384*cavity)+select(vec3f(0.),vec3f(.117,.109,.081)*base,eye);
  return GBuffer(vec4f(tint,gloss),packSurface(n,.015,true),packLight(bounce,.593+.271*cavity,skin));
}

@fragment fn laminateBody(v:Surface)->@location(0) vec4f {
  // Cycle the six atlas cells per coach, preserving the assignment
  // across moving doors, including the offset when they are fully open.
  var mark=v;
  if(materials[v.id].channels.y==12.){
    let cells=vec2f(2.,3.);
    let tile=v.uv*cells;
    let k=(u32(tile.x)+2u*u32(tile.y)+2u*u32(v.gi.z))%6u;
    mark.uv=(vec2f(f32(k%2u),f32(k/2u))+fract(tile))/cells;
  }
  let decal=signage(mark);
  if(v.gi.x==1.&&F.transit.y>.5&&dents[0].z>.5){
    return vec4f(decal.rgb,decal.a*(1.-enamel(v).z));
  }
  return decal;
}
