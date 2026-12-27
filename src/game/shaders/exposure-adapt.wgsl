@group(1) @binding(0) var dims:texture_2d<f32>;
@group(1) @binding(1) var<storage,read_write> meter:array<f32>;

// One group accumulates a weighted log-luminance histogram at quarter-stop
// resolution. Splat between bins to avoid exposure steps on a slow pan.
var<workgroup> histogram:array<atomic<u32>,64>;
var<workgroup> total:atomic<u32>;
var<workgroup> neutral:array<atomic<u32>,3>;

@compute @workgroup_size(256) fn adapt(@builtin(local_invocation_index) i:u32){
  let base=(vec2f(f32(i%32u),f32(i/32u))+.5)/vec2f(32.,16.);
  var weight=0u;
  var white=vec3f(0.);
  for(var j=0u;j<2u;j++){
    let uv=base+vec2f(0.,.5*f32(j));
    let c=textureSampleLevel(dims,linearClamp,uv*.9+.05,0).rgb;
    // Meter faces around the centre and discount the moving gun and hands.
    let d=uv-vec2f(.5,.46);
    let centre=1.83-.97*smoothstep(.012,.221,dot(d,d));
    let w=u32(1024.*centre*(1.-.7*smoothstep(.65,.94,uv.y)));
    let bin=clamp(4.*log2(max(.00098,lum(c)))+40.,0.,62.999);
    let high=u32(fract(bin)*f32(w));
    atomicAdd(&histogram[u32(bin)],w-high);
    atomicAdd(&histogram[u32(bin)+1u],high);
    weight+=w;
    // Infer a neutral from diffuse midtones. Discard saturated light
    // colours and tinted glass instead of cancelling the art direction.
    let peak=max(c.r,max(c.g,c.b));
    let chroma=(peak-min(c.r,min(c.g,c.b)))/max(.001,peak);
    let matte=smoothstep(.008,.045,peak)*(1.-smoothstep(.42,.91,peak));
    white+=c*(f32(w)*matte*(1.-smoothstep(.18,.48,chroma))/max(.001,peak));
  }
  atomicAdd(&total,weight);
  atomicAdd(&neutral[0],u32(white.r));
  atomicAdd(&neutral[1],u32(white.g));
  atomicAdd(&neutral[2],u32(white.b));
  workgroupBarrier();

  if(i==0u){
    // Trim isolated hot tubes, specular pins and black corners. A bright
    // opening filling much of the frame still calls for highlight protection.
    let count=f32(atomicLoad(&total));
    let low=.037*count;
    let high=.978*count;
    var cdf=0.;
    var mean=0.;
    var bright=0.;
    for(var k=0u;k<64u;k++){
      let amount=f32(atomicLoad(&histogram[k]));
      let stops=.25*f32(k)-10.;
      mean+=stops*(clamp(cdf+amount,low,high)-clamp(cdf,low,high));
      bright+=amount*smoothstep(-2.,-.46,stops);
      cdf+=amount;
    }
    mean/=high-low;
    let targetEV=-2.29-.81*mean-.27*smoothstep(.036,.235,bright/count);
    // Gradually run out of analogue gain in the tunnels. Preserve darkness
    // in a blackout instead of normalising every scene to middle grey.
    let knee=max(0.,targetEV-1.72);
    let goal=clamp(targetEV,-.67,1.72)+.47*(1.-exp(-knee/.47));
    let previous=log2(max(.001,meter[0]));
    let change=goal-previous;
    let dt=clamp(F.front.w,0.,.1);
    // Ignore short flashes while reacting promptly to sustained illumination.
    // Count down the hold in seconds, independent of render cadence.
    let burst=select(0.,1.-smoothstep(.0,.105,F.burst.w),F.burst.w>=0.);
    let pulse=max(burst,smoothstep(.038,.55,F.flash.w));
    let hold=max(pulse,meter[2]-17.*dt);
    let rate=select(1.88,4.92+5.1*smoothstep(.63,1.83,-change),change<0.);
    let settled=previous+change*(1.-exp(-dt*rate*(1.-.953*hold)));
    // Resizing adaptive targets discards temporal AA, not the camera's
    // exposure. A cut, fresh run or seek starts with a new reading.
    let play=F.health.y>.5;
    let elapsed=F.time.x-meter[3];
    let resize=play && meter[3]>=0. && elapsed>=0. && elapsed<=dt+.009 && (elapsed>0. || dt==0.);
    let valid=meter[1]>0. && (F.screen.x>.5 || resize);
    // White balance moves more slowly than exposure. Fall back to the
    // calibrated response under a coloured emergency lamp or a flare.
    let average=vec3f(vec3u(atomicLoad(&neutral[0]),atomicLoad(&neutral[1]),atomicLoad(&neutral[2])))/count;
    let grey=lum(average);
    let trust=smoothstep(.023,.16,grey)*(1.-F.key.z);
    let trim=(grey-average)/max(.01,grey);
    let correction=clamp(trim*.51,vec3f(-.056),vec3f(.056))*trust;
    let prior=vec3f(meter[4],meter[5],meter[6]);
    let response=select(1.,1.-exp(-dt*1.27*(1.-hold)),valid);
    let wb=mix(prior,correction,response);
    meter[4]=wb.r;
    meter[5]=wb.g;
    meter[6]=wb.b;
    meter[0]=exp2(select(goal,settled,valid));
    meter[1]=exp2(mean);
    meter[2]=select(pulse,hold,valid);
    meter[3]=select(-1.,F.time.x,play);
  }
}
