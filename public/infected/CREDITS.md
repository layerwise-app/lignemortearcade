# Ligne Morte character art

The infected use source assets released under [CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/) by [MakeHuman Community](https://www.makehumancommunity.org/). The source notices credit Data Collection AB, Joel Palmius and Jonas Hauquier. MakeHuman began as the work of Manuel Bastioni and contributors.

## Anatomical sources

The character builder reads the MH08 human mesh, selected body and expression targets, joint locations and default skin weights from the [MakeHuman data files at revision a8bc2d5](https://github.com/makehumancommunity/makehuman/tree/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data). These files carry CC0 notices or license metadata.

## Wardrobe and surface sources

The [MakeHuman system assets](https://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html) come from the [CC0 archive](https://files.makehumancommunity.org/asset_packs/makehuman_system_assets/makehuman_system_assets_cc0.zip).

| Role | Clothing and shoes | Skin source |
| --- | --- | --- |
| Commuter | `male_casualsuit01`, `shoes04` | `middleage_caucasian_male`, `middleage_caucasian_female` |
| Maintenance worker | `male_worksuit01`, `shoes02` | `middleage_asian_male`, `middleage_asian_female` |
| Transit security | `male_casualsuit05`, `shoes03` | `middleage_african_male` |

Shared inputs include `teeth_base` and the `low-poly` eye fitting guide.

## Adaptation

Ligne Morte supplies the character proportions and faces, procedural hair and beard strands, iris and tooth materials, injury patterns, fitted equipment, torn garments, surface wear, material baking, animation, body physics and blood effects. The build scripts in `tools/infected` record the exact input files and archive checksums. The game loads the resulting meshes and textures locally.

## Motion capture

Five locomotion performances come from the [Carnegie Mellon University Graphics Lab Motion Capture Database](https://mocap.cs.cmu.edu/), funded by NSF EIA-0196217. CMU permits adapting this data and including it in commercial products. The recordings may not be resold on their own, including in converted form. See the [CMU usage terms](https://mocap.cs.cmu.edu/) and [FAQ](https://mocap.cs.cmu.edu/faqs.php).

The motion builder samples skeleton tracks from [CodePawl's GLB conversion, revision acfbd6e](https://huggingface.co/datasets/codepawl/cmu-mocap-glb/tree/acfbd6e18d3f928a83767fa677de1b390f52291d/skeleton). The game uses phase curves for two runs (35_20 and 02_03), a shuffling reach (104_41), a stalking gait (120_22) and a limp (105_16). It retargets those curves to the three body shapes and solves contacts against the station. The original performances remain outside the game package.
