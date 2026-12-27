// Farthest first obstruction in each 16x16 patch of the sunlight map.
// A single hole leaves its tile open. This runs once per station load.
@group(0) @binding(0) var sunAtlas:texture_depth_2d;
@group(0) @binding(1) var<storage,read_write> ceiling:array<f32>;
@compute @workgroup_size(8,8)
fn reduceSun(@builtin(global_invocation_id) id:vec3u){
  let grid=textureDimensions(sunAtlas)/16u;
  if(any(id.xy>=grid)){return;}
  var depth=0.;
  for(var y=0u;y<16u;y++){
    let p=id.xy*16u+vec2u(0,y);
    for(var x=0u;x<16u;x++){
      depth=max(depth,textureLoad(sunAtlas,p+vec2u(x,0),0));
    }
  }
  ceiling[id.y*grid.x+id.x]=depth;
}
