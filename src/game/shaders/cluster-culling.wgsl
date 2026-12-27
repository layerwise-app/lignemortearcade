struct Cluster {
  lo:vec3f, first:u32,
  hi:vec3f, cellCount:u32
}
struct Wall {plane:vec4f, bounds:vec4f}
struct View {
  eye:vec3f, movement:f32,
  swing:f32, walls:u32, count:u32, groups:u32,
  planes:array<vec4f,6>,
  panels:array<Wall,24>,
  include:array<u32>
}
struct Draw {count:u32, instances:u32, start:u32, base:i32, first:u32}

@group(0) @binding(0) var<storage,read> view:View;
@group(0) @binding(1) var<storage,read> clusters:array<Cluster>;
@group(0) @binding(2) var<storage,read> original:array<u32>;
@group(0) @binding(3) var<storage,read_write> local:array<u32>;
@group(0) @binding(4) var<storage,read_write> blocks:array<u32>;
@group(0) @binding(5) var<storage,read_write> command:Draw;
@group(0) @binding(6) var<storage,read_write> visible:array<u32>;

// Keep every box which might enter the frustum before the next dispatch.
// For each point, change in signed distance is bounded by eye translation
// plus the change in unit plane normal times the distance to the point.
fn inFrustum(c:Cluster)->bool {
  let far=max(abs(c.lo-view.eye),abs(c.hi-view.eye));
  let allowance=view.movement+view.swing*length(far)+.006;
  for(var k=0u;k<6u;k++){
    let p=view.planes[k];
    let corner=select(c.lo,c.hi,p.xyz>=vec3f(0.));
    if(dot(p.xyz,corner)+p.w < -allowance){return false;}
  }
  return true;
}

// The box must be behind a real wall for every possible eye in the
// envelope. At the wall, each component of the ray intersection is a
// weighted average of the eye and the endpoint. Compare without dividing:
// (endpoint - edge) * eyeDistance > (edge - eye) * endpointDistance.
// Use the worst support value of each term over all eight box corners
// AND the whole eye interval. Always keep grazes and coplanar surfaces.
fn covered(c:Cluster)->bool {
  let m=view.movement;
  for(var i=0u;i<view.walls;i++){
    let p=view.panels[i].plane;
    let u=(c.lo.x-p.x)*p.y;
    let v=(c.hi.x-p.x)*p.y;
    if(min(u,v)<.024){continue;}
    let edge=view.panels[i].bounds;
    let delta=vec4f(c.lo.yz,-c.hi.yz)-vec4f(edge.xy,-edge.zw);
    let extent=vec4f(edge.xy-view.eye.yz,view.eye.yz-edge.zw)+m;
    if(all(delta*p.z-abs(delta)*m>max(extent*u,extent*v))){return true;}
  }
  return false;
}

// Both prefix scans are inclusive. No workgroup order assumptions, no
// atomics and no triangle reordering at equal depth.
var<workgroup> ping:array<u32,256>;
var<workgroup> pong:array<u32,256>;

fn prefix(lane:u32,count:u32)->u32 {
  ping[lane]=count;
  workgroupBarrier();
  for(var d=1u;d<256u;d*=4u){
    pong[lane]=ping[lane]+select(0u,ping[max(lane,d)-d],lane>=d);
    workgroupBarrier();
    ping[lane]=pong[lane]+select(0u,pong[max(lane,2u*d)-2u*d],lane>=2u*d);
    workgroupBarrier();
  }
  return ping[lane];
}

@compute @workgroup_size(256)
fn classify(@builtin(global_invocation_id) id:vec3u,@builtin(local_invocation_index) lane:u32,
            @builtin(workgroup_id) group:vec3u) {
  var count=0u;
  if(id.x<view.count){
    let c=clusters[id.x];
    if(view.include[c.cellCount>>16u]!=0u && inFrustum(c) && !covered(c)){
      count=c.cellCount&65535u;
    }
  }
  let end=prefix(lane,count);
  if(id.x<view.count){local[id.x]=((end-count)<<1u)|u32(count>0u);}
  if(lane==255u){blocks[group.x]=end;}
}

@compute @workgroup_size(256)
fn scan(@builtin(local_invocation_index) lane:u32){
  var count=0u;
  if(lane<view.groups){count=blocks[lane];}
  let end=prefix(lane,count);
  if(lane<view.groups){blocks[lane]=end-count;}
  if(lane==255u){command=Draw(end,1u,0u,0,0u);}
}

@compute @workgroup_size(32)
fn compact(@builtin(workgroup_id) id:vec3u,@builtin(local_invocation_index) lane:u32){
  let record=local[id.x];
  if((record&1u)==0u){return;}
  let c=clusters[id.x];
  let at=blocks[id.x/256u]+(record>>1u);
  let count=c.cellCount&65535u;
  for(var k=lane;k<count;k+=32u){
    visible[at+k]=original[c.first+k];
  }
}
