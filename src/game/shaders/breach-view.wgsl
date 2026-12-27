// Secondary view through the three breaches. The boulevard sits above the
// vault, with two opposing mansard roofs receding along the line. All planes
// use the player's actual station-space origin for the parallax.
fn streetSky(d:vec3f)->vec3f{
  if(d.y<.09){return fogColor(d);}
  let wind=F.eye.w*vec2f(.0137,.0034);
  let u=d.xz/(d.y+.27)*3.78-wind;
  var field=noise(u)*.506+.284*noise(u*2.15+1.83);
  field+=noise(u*4.167-3.57)*.136+noise(u*9.013)*.063+noise(u*19.08)*.031;
  let sky=F.sky.rgb*vec3f(.391,.463,.579);
  let clouds=mix(sky,vec3f(2.51,2.64,2.73),smoothstep(.334,.7,field));
  let cosTheta=sat(dot(d,F.sun.xyz));
  let disk=20.*smoothstep(.99926,.999993,cosTheta);
  let vis=1.-.7*smoothstep(.542,.744,field);
  let aureole=.165*pow(cosTheta,8.)+.59*pow(cosTheta,94.);
  let weather=F.energy.rgb*(aureole+disk)*vis+clouds*(1.17-.41*field);
  return weather;
}
fn street(d:vec3f)->vec3f{
  let daylight=streetSky(d);
  if(d.y<.084||abs(d.x)<.082){return daylight;}
  // Work in the same frame on both sides, +X pointing out from the road.
  let s=sign(d.x);
  let o=vec3f(F.eye.x*s,F.eye.y,F.eye.z);
  let rd=vec3f(abs(d.x),d.y,d.z);
  let curb=select(12.54,16.76,s>0.);
  let at=(curb-o.x)/rd.x;
  if(at<.1||at>76.){return daylight;}
  let p=o+at*rd;
  let lot=floor((p.z+1.24)/14.71);
  let seed=hash(vec2f(lot,s));
  let cornice=24.14+floor(seed*3.)*1.13;
  let storey=3.157;
  let dx=abs(fract(p.z*.3399)-.5);
  let y=fract((cornice-p.y)/storey);
  let win=hash(vec2f(floor(p.z*.3399),floor((cornice-p.y)/storey)));
  let finish=vec3f(.58,.541,.477)*(.591+seed*.542);
  let water=noise(p.zy*vec2f(16.453,.951));
  let patina=.567+.228*noise(p.zy*1.56)+.247*water+.148*noise(p.zy*vec2f(38.1,22.37));
  var li=finish*patina;
  if(p.y<cornice){
    let frame=dx<.261&&y>.142&&y<.856;
    let pane=dx<.219&&y>.178&&y<.816;
    if(frame){li*=.219;}
    if(pane){
      let panes=fract(y*5.1);
      let paneColor=vec3f(.031,.039,.043)+win*win*vec3f(.14,.213,.232);
      let room=p+rd*(.363/rd.x);
      let jamb=abs(fract(room.z*.3399)-.5)>.216||fract((cornice-room.y)/storey)>.821;
      let curtain=noise(vec2f(room.z*23.753,room.y*.476))*.37;
      let reflection=noise(vec2f(p.z*.478,p.y*1.94+floor(panes+.04)));
      li=paneColor*(.473+reflection*.914)+select(vec3f(0),finish*curtain,win>.643);
      if(win>.927){li+=vec3f(.491,.167,.031);}
      if(win<.206&&panes>.26+water*.32){li*=.153;}
      if(jamb||p.y>cornice-.81){li*=.284;}
      if(dx<.011||panes<.055){li=mix(li*.24,vec3f(.038),.64);}
    }
    if(dx<.285&&y>.805&&y<.868){li=finish*.355;}
    let seam=fract((cornice-p.y)*2.534);
    if(!frame&&seam<.041){li*=.591;}
    let louvre=dx>.251&&dx<.417&&y>.142&&y<.856&&win<.372;
    if(louvre){li=vec3f(.132,.169,.175)*(.376+fract(p.y*8.51))*(.743+.545*water);}
    let lower=fract((cornice-p.y+.443)/storey);
    let bay=abs(fract((p.z+.027)*.06798)-.51);
    // Floor slabs, stone corbels, moldings, drainpipes and their cast shadows.
    let ledgeShade=smoothstep(.03,.094,y)*(1.-smoothstep(.824,.936,y));
    let castShadow=select(.16,.47,lower>.51);
    li*=.361+.611*ledgeShade+.118*noise(p.zy*.518);
    if(dx>.449){li*=mix(.473,.814,water);}
    if(y>.826&&y<.924){li*=.312+.324*fract(p.y*7.54);}
    if(dx<.281&&y>.845&&y<.967-dx*.197){li*=.313;}
    if(y>.822&&y<.84){li=finish*.765;}
    if(bay>.462){li*=.539+.277*fract(p.z*6.37);}
    if(bay>.49){li=vec3f(.053,.081,.087)*(.56+fract(p.z*6.8));}
    if(s<0.){li*=.515+castShadow;}
    // Project the wrought-iron balustrade on its own plane.
    let ledge=p-rd*(.701/rd.x);
    let g=fract((cornice-ledge.y)/storey);
    if(g>.537&&g<.844){
      let rail=abs(fract(ledge.z*4.78)-.5);
      let spiral=abs(sin(ledge.z*10.01)*.084+g-.692);
      if(g<.559||g>.811||rail<.069||spiral<.009){li*=.073;}
    }
    if(g>.831&&g<.914){li*=.193+.23*fract(ledge.y*8.14);}
    if(g>.84&&g<.851){li+=finish*.319;}
    if(g>.916&&g<.976&&abs(fract(ledge.z*1.02)-.5)<.065){li*=.173;}
    if(p.y>cornice-.337){li*=.233+.22*fract(p.y*10.);}
  }else{
    let dz=rd.x-.33*rd.y;
    if(dz<.002){return daylight;}
    let roof=o+rd*((curb-o.x-.33*(cornice-o.y))/dz);
    let h=roof.y-cornice;
    if(h<3.035){
      let zinc=.78+.213*noise(roof.zy*3.47);
      li=vec3f(.148,.171,.194)*zinc;
      if(fract(roof.z*2.01)<.067){li*=.286;}
      li*=.563+.413*noise(roof.zy*vec2f(7.11,.703));
      if(h>2.87){li*=.133;}
      // Dormers remain plumb while the zinc slopes back.
      let q=p+rd*(.164/rd.x);
      let b=abs(fract(q.z*.3399)-.5);
      let r=q.y-cornice;
      if(b<.231&&r>.204&&r<2.483-2.37*b){
        li=finish*.742;
        if(b<.171&&r>.46&&r<1.793){li=vec3f(.048,.062,.078)*select(1.,.254,b<.008||abs(r-1.159)<.041);}
        if(r>2.376-2.37*b||r<.451){li*=.238;}
      }
    }else{
      let stack=p+rd*(1.57/rd.x);
      let h2=stack.y-cornice;
      let t=fract((stack.z+seed*3.)/8.38);
      if(t<.228&&h2<4.64){
        li=vec3f(.217,.147,.122)*patina;
        if(h2>4.324||fract(h2*6.41)<.099){li*=.361;}
      }else if(t<.211&&fract(t*21.)<.481&&h2<4.98+.235*sin(floor(t*21.)+seed)){
        li=vec3f(.121,.073,.046);
      }else{
        return daylight;
      }
    }
  }
  let light=select(vec3f(1.59,1.52,1.34),vec3f(.578,.654,.747),s>0.);
  let haze=.031+.13*smoothstep(12.,57.,at);
  return li*light+vec3f(.79,.88,1.)*haze;
}
