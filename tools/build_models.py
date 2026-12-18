import bpy
import bmesh
import math
import os
from mathutils import Vector, Matrix

OUTPUT_DIR = "/workspace/assets/models"
os.makedirs(OUTPUT_DIR, exist_ok=True)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_vcol_material(name, roughness=0.45, metallic=0.1, emission_strength=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    vcol = nt.nodes.new("ShaderNodeVertexColor")
    vcol.layer_name = "Col"

    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if emission_strength > 0.0:
        nt.links.new(vcol.outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = emission_strength

    nt.links.new(vcol.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def create_tapered_limb(
    name,
    bottom_r,
    top_r,
    length,
    segments=8,
    rings=3,
    color_bottom=(0.8, 0.8, 0.8),
    color_top=(0.9, 0.9, 0.9),
    offset=(0.0, 0.0, 0.0),
    z_dir=-1.0,
    squash_y=1.0,
    mat=None,
    bulge=0.0,
):
    """Creates a sculpted low-poly tapered prism/cylinder whose origin is at the joint (0,0,0)."""
    mesh = bpy.data.meshes.new(name + "_Mesh")
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)

    bm = bmesh.new()
    ring_verts = []
    for r_idx in range(rings + 1):
        t = r_idx / rings
        z = offset[2] + z_dir * (t * length)
        rad = bottom_r * (1.0 - t) + top_r * t + math.sin(t * math.pi) * bulge
        verts = []
        for s_idx in range(segments):
            ang = (s_idx / segments) * math.tau + (math.pi / segments)
            x = offset[0] + math.cos(ang) * rad
            y = offset[1] + math.sin(ang) * rad * squash_y
            verts.append(bm.verts.new((x, y, z)))
        ring_verts.append(verts)

    # Connect rings
    for r_idx in range(rings):
        r0 = ring_verts[r_idx]
        r1 = ring_verts[r_idx + 1]
        for s_idx in range(segments):
            sn = (s_idx + 1) % segments
            if z_dir >= 0:
                bm.faces.new((r0[s_idx], r0[sn], r1[sn], r1[s_idx]))
            else:
                bm.faces.new((r0[sn], r0[s_idx], r1[s_idx], r1[sn]))

    # Caps
    if z_dir >= 0:
        bm.faces.new(list(reversed(ring_verts[0])))
        bm.faces.new(ring_verts[-1])
    else:
        bm.faces.new(ring_verts[0])
        bm.faces.new(list(reversed(ring_verts[-1])))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    # UV unwrap via cylindrical/box projection
    uv_layer = bm.loops.layers.uv.new("UVMap")
    vcol_layer = bm.loops.layers.color.new("Col")

    min_z = min(v.co.z for v in bm.verts)
    max_z = max(v.co.z for v in bm.verts)
    span_z = max(max_z - min_z, 1e-4)

    for f in bm.faces:
        # Subtle directional AO based on face normal Z
        ao = 0.84 + 0.16 * max(0.0, (f.normal.z + 1.0) * 0.5)
        for loop in f.loops:
            v = loop.vert.co
            tz = (v.co.z - min_z) / span_z if hasattr(v, "co") else (v.z - min_z) / span_z
            ang = math.atan2(v.y, v.x)
            loop[uv_layer].uv = ((ang / math.tau) + 0.5, tz)
            c = [
                (color_bottom[i] * (1.0 - tz) + color_top[i] * tz) * ao
                for i in range(3)
            ]
            loop[vcol_layer] = (c[0], c[1], c[2], 1.0)

    bm.to_mesh(mesh)
    bm.free()

    # Keep flat shading for crisp low-poly look
    for poly in mesh.polygons:
        poly.use_smooth = False

    if mat is not None:
        obj.data.materials.append(mat)
    return obj


def add_sculpted_box(
    bm,
    center,
    size,
    color,
    taper_top=1.0,
    bevel_top=0.0,
    uv_layer=None,
    vcol_layer=None,
):
    """Adds a beveled/tapered low-poly block into an existing bmesh."""
    cx, cy, cz = center
    hx, hy, hz = size[0] * 0.5, size[1] * 0.5, size[2] * 0.5

    b0 = bm.verts.new((cx - hx, cy - hy, cz - hz))
    b1 = bm.verts.new((cx + hx, cy - hy, cz - hz))
    b2 = bm.verts.new((cx + hx, cy + hy, cz - hz))
    b3 = bm.verts.new((cx - hx, cy + hy, cz - hz))

    tx = hx * taper_top
    ty = hy * taper_top
    t0 = bm.verts.new((cx - tx, cy - ty, cz + hz - bevel_top))
    t1 = bm.verts.new((cx + tx, cy - ty, cz + hz - bevel_top))
    t2 = bm.verts.new((cx + tx, cy + ty, cz + hz - bevel_top))
    t3 = bm.verts.new((cx - tx, cy + ty, cz + hz - bevel_top))

    faces = [
        bm.faces.new((b3, b2, b1, b0)),  # bottom
        bm.faces.new((t0, t1, t2, t3)),  # top
        bm.faces.new((b0, b1, t1, t0)),  # front
        bm.faces.new((b1, b2, t2, t1)),  # right
        bm.faces.new((b2, b3, t3, t2)),  # back
        bm.faces.new((b3, b0, t0, t3)),  # left
    ]
    bmesh.ops.recalc_face_normals(bm, faces=faces)

    for f in faces:
        ao = 0.82 + 0.18 * max(0.0, (f.normal.z + 1.0) * 0.5)
        for loop in f.loops:
            co = loop.vert.co
            loop[uv_layer].uv = (
                (co.x - (cx - hx)) / max(size[0], 1e-4),
                (co.z - (cz - hz)) / max(size[2], 1e-4),
            )
            loop[vcol_layer] = (
                min(1.0, color[0] * ao),
                min(1.0, color[1] * ao),
                min(1.0, color[2] * ao),
                1.0,
            )


def create_composite_part(name, blocks, mat):
    mesh = bpy.data.meshes.new(name + "_Mesh")
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    vcol_layer = bm.loops.layers.color.new("Col")

    for blk in blocks:
        add_sculpted_box(
            bm,
            blk["center"],
            blk["size"],
            blk["color"],
            taper_top=blk.get("taper", 1.0),
            bevel_top=blk.get("bevel", 0.0),
            uv_layer=uv_layer,
            vcol_layer=vcol_layer,
        )

    bm.to_mesh(mesh)
    bm.free()
    for poly in mesh.polygons:
        poly.use_smooth = False
    obj.data.materials.append(mat)
    return obj


def build_fighter(spec):
    clear_scene()
    mat_body = make_vcol_material(spec["name"] + "_Mat", roughness=0.48, metallic=0.12)

    s = spec["dims"]
    pal = spec["palette"]

    # Root empty at (0, 0, 0)
    root = bpy.data.objects.new("FighterRoot", None)
    bpy.context.collection.objects.link(root)

    # Dimensions
    foot_h = s["foot_h"]
    shin_len = s["shin_len"]
    thigh_len = s["thigh_len"]
    pelvis_z = foot_h + shin_len + thigh_len
    torso_h = s["torso_h"]
    shoulder_w = s["shoulder_w"]
    hip_w = s["hip_w"]
    upper_arm_len = s["upper_arm_len"]
    forearm_len = s["forearm_len"]
    glove_s = s["glove_s"]
    head_s = s["head_s"]

    # Pelvis / Shorts (origin at hip center)
    pelvis_blocks = [
        {
            "center": (0.0, 0.0, 0.04),
            "size": (hip_w * 2.35, s["torso_d"] * 0.92, s["pelvis_h"]),
            "color": pal["shorts"],
            "taper": 1.06,
        },
        # Championship belt / waistband
        {
            "center": (0.0, 0.0, s["pelvis_h"] * 0.45),
            "size": (hip_w * 2.45, s["torso_d"] * 0.98, 0.09),
            "color": pal["accent"],
            "taper": 1.0,
        },
        # Belt buckle front (+Y is forward in Blender -> -Z in Three? Wait: in glTF, Blender +X=right, +Z=up, -Y=front -> Three.js +X=right, +Y=up, +Z=front! So face toward +X for 2.5D side view or +Z for front!)
        # Let's build fighters facing +X (or facing -Y in Blender = +Z in Three.js, then rotate Y in Three.js to face left/right).
        # Standard glTF convention: character faces -Y in Blender (which becomes +Z in Three.js).
        {
            "center": (0.0, -s["torso_d"] * 0.50, s["pelvis_h"] * 0.45),
            "size": (0.14, 0.04, 0.11),
            "color": pal["trim"],
            "taper": 0.9,
        },
    ]
    pelvis = create_composite_part("Pelvis", pelvis_blocks, mat_body)
    pelvis.location = (0.0, 0.0, pelvis_z)
    pelvis.parent = root

    # Torso (origin at waist)
    torso_blocks = [
        # Lower torso / abs
        {
            "center": (0.0, 0.0, torso_h * 0.25),
            "size": (shoulder_w * 1.32, s["torso_d"] * 0.88, torso_h * 0.52),
            "color": pal["skin"] if spec.get("shirtless") else pal["primary"],
            "taper": 1.18,
        },
        # Upper chest / lats
        {
            "center": (0.0, -0.015, torso_h * 0.72),
            "size": (shoulder_w * 1.92, s["torso_d"] * 1.06, torso_h * 0.54),
            "color": pal["primary"],
            "taper": 0.94,
        },
        # Chest emblem / stripe
        {
            "center": (0.0, -s["torso_d"] * 0.54, torso_h * 0.72),
            "size": (shoulder_w * 0.95, 0.04, torso_h * 0.22),
            "color": pal["accent"],
            "taper": 0.85,
        },
        # Shoulder pads / deltoid accents
        {
            "center": (-shoulder_w * 0.96, 0.0, torso_h * 0.88),
            "size": (s["arm_r"] * 2.5, s["arm_r"] * 2.4, s["arm_r"] * 2.1),
            "color": pal["secondary"],
            "taper": 0.82,
        },
        {
            "center": (shoulder_w * 0.96, 0.0, torso_h * 0.88),
            "size": (s["arm_r"] * 2.5, s["arm_r"] * 2.4, s["arm_r"] * 2.1),
            "color": pal["secondary"],
            "taper": 0.82,
        },
    ]
    if spec.get("hood"):
        torso_blocks.append(
            {
                "center": (0.0, 0.08, torso_h * 0.96),
                "size": (shoulder_w * 1.25, s["torso_d"] * 0.85, 0.16),
                "color": pal["secondary"],
                "taper": 0.85,
            }
        )

    torso = create_composite_part("Torso", torso_blocks, mat_body)
    torso.location = (0.0, 0.0, s["pelvis_h"] * 0.45)
    torso.parent = pelvis

    # Head (origin at neck base)
    head_blocks = [
        # Neck
        {
            "center": (0.0, 0.0, 0.05),
            "size": (head_s * 0.52, head_s * 0.52, 0.12),
            "color": pal["skin"],
            "taper": 0.95,
        },
        # Cranium / Face
        {
            "center": (0.0, -0.01, 0.09 + head_s * 0.50),
            "size": (head_s * 0.96, head_s * 1.02, head_s * 1.06),
            "color": pal["skin"],
            "taper": 0.90,
        },
        # Hair / Headgear top
        {
            "center": (0.0, 0.02, 0.09 + head_s * 0.98),
            "size": (head_s * 1.04, head_s * 1.08, head_s * 0.36),
            "color": pal["hair"],
            "taper": 0.78,
        },
        # Headband / Visor across brow
        {
            "center": (0.0, -head_s * 0.46, 0.09 + head_s * 0.68),
            "size": (head_s * 1.02, 0.07, head_s * 0.22),
            "color": pal["accent"],
            "taper": 0.98,
        },
        # Eyes / expressive brow mask
        {
            "center": (-head_s * 0.22, -head_s * 0.51, 0.09 + head_s * 0.54),
            "size": (head_s * 0.22, 0.04, head_s * 0.12),
            "color": (0.08, 0.10, 0.14),
            "taper": 1.0,
        },
        {
            "center": (head_s * 0.22, -head_s * 0.51, 0.09 + head_s * 0.54),
            "size": (head_s * 0.22, 0.04, head_s * 0.12),
            "color": (0.08, 0.10, 0.14),
            "taper": 1.0,
        },
    ]
    if spec.get("headband_tails"):
        head_blocks.append(
            {
                "center": (0.0, head_s * 0.62, 0.09 + head_s * 0.58),
                "size": (0.09, 0.26, 0.08),
                "color": pal["accent"],
                "taper": 0.6,
            }
        )
    if spec.get("crest"):
        head_blocks.append(
            {
                "center": (0.0, 0.02, 0.09 + head_s * 1.24),
                "size": (head_s * 0.26, head_s * 0.92, head_s * 0.34),
                "color": pal["accent"],
                "taper": 0.55,
            }
        )

    head = create_composite_part("Head", head_blocks, mat_body)
    head.location = (0.0, 0.0, torso_h * 0.98)
    head.parent = torso

    # Arms (Left = -X, Right = +X)
    for side, sx in (("L", -1.0), ("R", 1.0)):
        upper_arm = create_tapered_limb(
            f"Arm{side}",
            bottom_r=s["arm_r"] * 1.05,
            top_r=s["arm_r"] * 0.85,
            length=upper_arm_len,
            segments=6,
            rings=2,
            color_bottom=pal["skin"],
            color_top=pal["skin"],
            z_dir=-1.0,
            mat=mat_body,
            bulge=0.015,
        )
        upper_arm.location = (sx * shoulder_w, 0.0, torso_h * 0.86)
        upper_arm.parent = torso

        # Forearm + Boxing Glove (origin at elbow)
        forearm_blocks = [
            # Forearm
            {
                "center": (0.0, 0.0, -forearm_len * 0.42),
                "size": (s["arm_r"] * 1.65, s["arm_r"] * 1.65, forearm_len * 0.85),
                "color": pal["skin"],
                "taper": 1.05,
            },
            # Wrist tape / cuff
            {
                "center": (0.0, 0.0, -forearm_len * 0.86),
                "size": (glove_s * 0.72, glove_s * 0.72, 0.10),
                "color": pal["trim"],
                "taper": 1.0,
            },
            # Oversized low-poly boxing glove
            {
                "center": (0.0, -0.02, -forearm_len - glove_s * 0.36),
                "size": (glove_s, glove_s * 1.12, glove_s * 0.96),
                "color": pal["glove"],
                "taper": 0.88,
            },
            # Thumb guard
            {
                "center": (-sx * glove_s * 0.42, -glove_s * 0.22, -forearm_len - glove_s * 0.28),
                "size": (glove_s * 0.36, glove_s * 0.52, glove_s * 0.48),
                "color": pal["accent"],
                "taper": 0.85,
            },
        ]
        forearm = create_composite_part(f"Forearm{side}", forearm_blocks, mat_body)
        forearm.location = (0.0, 0.0, -upper_arm_len)
        forearm.parent = upper_arm

    # Legs (Left = -X, Right = +X)
    for side, sx in (("L", -1.0), ("R", 1.0)):
        thigh = create_tapered_limb(
            f"Leg{side}",
            bottom_r=s["leg_r"] * 1.15,
            top_r=s["leg_r"] * 0.92,
            length=thigh_len,
            segments=6,
            rings=2,
            color_bottom=pal["shorts"],
            color_top=pal["skin"],
            z_dir=-1.0,
            mat=mat_body,
            bulge=0.015,
        )
        thigh.location = (sx * hip_w, 0.0, 0.0)
        thigh.parent = pelvis

        # Shin + Boot (origin at knee)
        shin_blocks = [
            # Shin / shin guard
            {
                "center": (0.0, 0.0, -shin_len * 0.46),
                "size": (s["leg_r"] * 1.72, s["leg_r"] * 1.78, shin_len * 0.94),
                "color": pal["secondary"],
                "taper": 1.08,
            },
            # Boot / Foot (bottom touches z = -shin_len - foot_h)
            {
                "center": (0.0, -0.05, -shin_len - foot_h * 0.5),
                "size": (s["leg_r"] * 1.88, s["leg_r"] * 2.85, foot_h),
                "color": pal["boots"],
                "taper": 0.86,
            },
            # Boot sole accent
            {
                "center": (0.0, -0.05, -shin_len - foot_h + 0.025),
                "size": (s["leg_r"] * 1.94, s["leg_r"] * 2.92, 0.05),
                "color": pal["trim"],
                "taper": 1.0,
            },
        ]
        shin = create_composite_part(f"Shin{side}", shin_blocks, mat_body)
        shin.location = (0.0, 0.0, -thigh_len)
        shin.parent = thigh

    # Ground precisely so min_z == 0.0
    bpy.context.view_layer.update()
    min_z = float("inf")
    for obj in bpy.data.objects:
        if obj.type == "MESH":
            for v in obj.data.vertices:
                w = obj.matrix_world @ v.co
                if w.z < min_z:
                    min_z = w.z
    if min_z != float("inf") and abs(min_z) > 1e-5:
        root.location.z -= min_z
        bpy.context.view_layer.update()

    out_path = os.path.join(OUTPUT_DIR, f"{spec['id']}.glb")
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        export_lights=False,
        export_cameras=False,
        export_yup=True,
        export_texcoords=True,
        export_normals=True,
        export_vertex_color="ACTIVE",
        export_materials="EXPORT",
    )
    print(f"Exported {out_path}")


def scale_dims(base, **overrides):
    d = dict(base)
    d.update(overrides)
    return d


DIMS_LIGHT = {
    "foot_h": 0.13, "shin_len": 0.44, "thigh_len": 0.44, "pelvis_h": 0.22,
    "torso_h": 0.56, "torso_d": 0.28, "shoulder_w": 0.27, "hip_w": 0.13,
    "upper_arm_len": 0.30, "forearm_len": 0.28, "arm_r": 0.068, "leg_r": 0.082,
    "glove_s": 0.19, "head_s": 0.27,
}

DIMS_HEAVY = {
    "foot_h": 0.16, "shin_len": 0.44, "thigh_len": 0.44, "pelvis_h": 0.28,
    "torso_h": 0.68, "torso_d": 0.44, "shoulder_w": 0.40, "hip_w": 0.19,
    "upper_arm_len": 0.35, "forearm_len": 0.33, "arm_r": 0.105, "leg_r": 0.125,
    "glove_s": 0.28, "head_s": 0.30,
}

DIMS_TALL = {
    "foot_h": 0.14, "shin_len": 0.56, "thigh_len": 0.56, "pelvis_h": 0.23,
    "torso_h": 0.62, "torso_d": 0.30, "shoulder_w": 0.30, "hip_w": 0.14,
    "upper_arm_len": 0.38, "forearm_len": 0.36, "arm_r": 0.072, "leg_r": 0.088,
    "glove_s": 0.21, "head_s": 0.27,
}

DIMS_SHORT = {
    "foot_h": 0.13, "shin_len": 0.32, "thigh_len": 0.32, "pelvis_h": 0.22,
    "torso_h": 0.46, "torso_d": 0.34, "shoulder_w": 0.28, "hip_w": 0.15,
    "upper_arm_len": 0.25, "forearm_len": 0.24, "arm_r": 0.080, "leg_r": 0.095,
    "glove_s": 0.23, "head_s": 0.29,
}

DIMS_WIDE = {
    "foot_h": 0.16, "shin_len": 0.38, "thigh_len": 0.39, "pelvis_h": 0.32,
    "torso_h": 0.62, "torso_d": 0.50, "shoulder_w": 0.46, "hip_w": 0.24,
    "upper_arm_len": 0.32, "forearm_len": 0.30, "arm_r": 0.115, "leg_r": 0.138,
    "glove_s": 0.27, "head_s": 0.31,
}

DIMS_BALANCED = {
    "foot_h": 0.14, "shin_len": 0.47, "thigh_len": 0.47, "pelvis_h": 0.24,
    "torso_h": 0.60, "torso_d": 0.33, "shoulder_w": 0.33, "hip_w": 0.15,
    "upper_arm_len": 0.33, "forearm_len": 0.31, "arm_r": 0.084, "leg_r": 0.098,
    "glove_s": 0.22, "head_s": 0.28,
}


FIGHTERS = [
    # 1. Zephyr (Light)
    {
        "id": "zephyr", "name": "Zephyr", "shirtless": False, "headband_tails": True, "hood": False, "crest": False,
        "dims": scale_dims(DIMS_LIGHT),
        "palette": {
            "skin": (0.86, 0.67, 0.52), "primary": (0.06, 0.72, 0.84), "secondary": (0.08, 0.22, 0.34),
            "shorts": (0.09, 0.16, 0.26), "accent": (0.20, 0.96, 0.92), "glove": (0.05, 0.84, 0.94),
            "boots": (0.10, 0.18, 0.28), "trim": (0.94, 0.96, 1.00), "hair": (0.10, 0.14, 0.22),
        },
    },
    # 2. Vortex (Light)
    {
        "id": "vortex", "name": "Vortex", "shirtless": False, "headband_tails": True, "hood": False, "crest": True,
        "dims": scale_dims(DIMS_LIGHT, shoulder_w=0.28, torso_h=0.58),
        "palette": {
            "skin": (0.78, 0.58, 0.45), "primary": (0.38, 0.16, 0.82), "secondary": (0.14, 0.08, 0.32),
            "shorts": (0.12, 0.08, 0.24), "accent": (0.68, 0.42, 1.00), "glove": (0.56, 0.26, 0.96),
            "boots": (0.16, 0.10, 0.34), "trim": (0.85, 0.92, 1.00), "hair": (0.18, 0.08, 0.36),
        },
    },
    # 3. Spark (Light)
    {
        "id": "spark", "name": "Spark", "shirtless": False, "headband_tails": False, "hood": False, "crest": True,
        "dims": scale_dims(DIMS_LIGHT, shin_len=0.46, glove_s=0.20),
        "palette": {
            "skin": (0.64, 0.44, 0.30), "primary": (0.95, 0.74, 0.08), "secondary": (0.18, 0.20, 0.28),
            "shorts": (0.14, 0.16, 0.22), "accent": (0.24, 0.92, 1.00), "glove": (0.98, 0.82, 0.12),
            "boots": (0.18, 0.20, 0.26), "trim": (1.00, 0.96, 0.70), "hair": (0.98, 0.84, 0.16),
        },
    },
    # 4. Titan (Heavy)
    {
        "id": "titan", "name": "Titan", "shirtless": True, "headband_tails": False, "hood": False, "crest": False,
        "dims": scale_dims(DIMS_HEAVY),
        "palette": {
            "skin": (0.76, 0.52, 0.38), "primary": (0.78, 0.14, 0.16), "secondary": (0.34, 0.10, 0.12),
            "shorts": (0.18, 0.10, 0.12), "accent": (0.96, 0.74, 0.16), "glove": (0.86, 0.14, 0.14),
            "boots": (0.20, 0.12, 0.12), "trim": (0.98, 0.82, 0.28), "hair": (0.14, 0.08, 0.07),
        },
    },
    # 5. Goliath (Heavy)
    {
        "id": "goliath", "name": "Goliath", "shirtless": True, "headband_tails": False, "hood": False, "crest": True,
        "dims": scale_dims(DIMS_HEAVY, torso_h=0.72, shoulder_w=0.43, glove_s=0.30),
        "palette": {
            "skin": (0.58, 0.38, 0.26), "primary": (0.24, 0.38, 0.22), "secondary": (0.14, 0.20, 0.14),
            "shorts": (0.18, 0.18, 0.14), "accent": (0.92, 0.48, 0.12), "glove": (0.78, 0.34, 0.10),
            "boots": (0.16, 0.14, 0.12), "trim": (0.92, 0.86, 0.64), "hair": (0.10, 0.08, 0.07),
        },
    },
    # 6. Anvil (Heavy)
    {
        "id": "anvil", "name": "Anvil", "shirtless": False, "headband_tails": False, "hood": True, "crest": False,
        "dims": scale_dims(DIMS_HEAVY, torso_d=0.46, arm_r=0.112, glove_s=0.29),
        "palette": {
            "skin": (0.82, 0.64, 0.50), "primary": (0.36, 0.42, 0.48), "secondary": (0.18, 0.22, 0.28),
            "shorts": (0.14, 0.17, 0.22), "accent": (0.98, 0.44, 0.16), "glove": (0.54, 0.60, 0.68),
            "boots": (0.18, 0.20, 0.24), "trim": (0.94, 0.96, 0.98), "hair": (0.24, 0.26, 0.30),
        },
    },
    # 7. Stride (Tall)
    {
        "id": "stride", "name": "Stride", "shirtless": False, "headband_tails": False, "hood": False, "crest": False,
        "dims": scale_dims(DIMS_TALL),
        "palette": {
            "skin": (0.62, 0.41, 0.28), "primary": (0.16, 0.34, 0.86), "secondary": (0.10, 0.16, 0.36),
            "shorts": (0.12, 0.20, 0.48), "accent": (0.98, 0.62, 0.10), "glove": (0.96, 0.54, 0.08),
            "boots": (0.14, 0.24, 0.56), "trim": (0.96, 0.94, 0.88), "hair": (0.08, 0.08, 0.10),
        },
    },
    # 8. Reacher (Tall)
    {
        "id": "reacher", "name": "Reacher", "shirtless": False, "headband_tails": True, "hood": False, "crest": False,
        "dims": scale_dims(DIMS_TALL, upper_arm_len=0.42, forearm_len=0.40, shin_len=0.58),
        "palette": {
            "skin": (0.84, 0.66, 0.50), "primary": (0.08, 0.58, 0.52), "secondary": (0.06, 0.24, 0.24),
            "shorts": (0.08, 0.18, 0.20), "accent": (0.98, 0.32, 0.56), "glove": (0.92, 0.24, 0.48),
            "boots": (0.08, 0.26, 0.26), "trim": (0.94, 0.98, 0.96), "hair": (0.14, 0.10, 0.16),
        },
    },
    # 9. Apex (Balanced)
    {
        "id": "apex", "name": "Apex", "shirtless": False, "headband_tails": True, "hood": False, "crest": False,
        "dims": scale_dims(DIMS_BALANCED),
        "palette": {
            "skin": (0.82, 0.62, 0.46), "primary": (0.88, 0.18, 0.24), "secondary": (0.12, 0.16, 0.26),
            "shorts": (0.12, 0.14, 0.22), "accent": (0.98, 0.80, 0.14), "glove": (0.92, 0.20, 0.22),
            "boots": (0.14, 0.16, 0.24), "trim": (0.98, 0.96, 0.90), "hair": (0.12, 0.10, 0.10),
        },
    },
    # 10. Blink (Short)
    {
        "id": "blink", "name": "Blink", "shirtless": False, "headband_tails": True, "hood": False, "crest": False,
        "dims": scale_dims(DIMS_SHORT, shoulder_w=0.26, torso_d=0.30),
        "palette": {
            "skin": (0.88, 0.70, 0.56), "primary": (0.94, 0.22, 0.62), "secondary": (0.22, 0.08, 0.26),
            "shorts": (0.16, 0.08, 0.22), "accent": (0.20, 0.94, 0.96), "glove": (0.98, 0.28, 0.68),
            "boots": (0.20, 0.10, 0.28), "trim": (0.98, 0.94, 1.00), "hair": (0.12, 0.08, 0.16),
        },
    },
    # 11. Pebble (Short)
    {
        "id": "pebble", "name": "Pebble", "shirtless": False, "headband_tails": False, "hood": True, "crest": False,
        "dims": scale_dims(DIMS_SHORT),
        "palette": {
            "skin": (0.88, 0.72, 0.56), "primary": (0.14, 0.72, 0.36), "secondary": (0.08, 0.36, 0.20),
            "shorts": (0.14, 0.22, 0.16), "accent": (0.98, 0.86, 0.16), "glove": (0.96, 0.78, 0.12),
            "boots": (0.12, 0.26, 0.18), "trim": (0.95, 0.98, 0.92), "hair": (0.28, 0.18, 0.10),
        },
    },
    # 12. Zip (Short)
    {
        "id": "zip", "name": "Zip", "shirtless": False, "headband_tails": False, "hood": False, "crest": True,
        "dims": scale_dims(DIMS_SHORT, shin_len=0.35, thigh_len=0.34, glove_s=0.21),
        "palette": {
            "skin": (0.72, 0.52, 0.36), "primary": (0.10, 0.54, 0.96), "secondary": (0.08, 0.20, 0.44),
            "shorts": (0.10, 0.16, 0.32), "accent": (0.64, 0.98, 0.16), "glove": (0.58, 0.94, 0.14),
            "boots": (0.10, 0.22, 0.48), "trim": (0.96, 0.98, 1.00), "hair": (0.12, 0.16, 0.28),
        },
    },
    # 13. Boulda (Wide)
    {
        "id": "boulda", "name": "Boulda", "shirtless": True, "headband_tails": False, "hood": False, "crest": False,
        "dims": scale_dims(DIMS_WIDE),
        "palette": {
            "skin": (0.72, 0.54, 0.40), "primary": (0.58, 0.36, 0.18), "secondary": (0.30, 0.20, 0.12),
            "shorts": (0.24, 0.18, 0.12), "accent": (0.96, 0.58, 0.14), "glove": (0.68, 0.42, 0.20),
            "boots": (0.24, 0.18, 0.14), "trim": (0.92, 0.84, 0.72), "hair": (0.20, 0.14, 0.10),
        },
    },
    # 14. SumoX (Wide)
    {
        "id": "sumox", "name": "SumoX", "shirtless": True, "headband_tails": True, "hood": False, "crest": True,
        "dims": scale_dims(DIMS_WIDE, shoulder_w=0.48, hip_w=0.26, torso_d=0.54),
        "palette": {
            "skin": (0.86, 0.68, 0.52), "primary": (0.84, 0.14, 0.24), "secondary": (0.16, 0.12, 0.22),
            "shorts": (0.78, 0.12, 0.22), "accent": (0.98, 0.84, 0.22), "glove": (0.88, 0.16, 0.26),
            "boots": (0.16, 0.14, 0.20), "trim": (0.98, 0.96, 0.92), "hair": (0.08, 0.08, 0.10),
        },
    },
    # 15. Crater (Wide)
    {
        "id": "crater", "name": "Crater", "shirtless": False, "headband_tails": False, "hood": True, "crest": False,
        "dims": scale_dims(DIMS_WIDE, torso_h=0.64, glove_s=0.30),
        "palette": {
            "skin": (0.64, 0.46, 0.34), "primary": (0.26, 0.22, 0.30), "secondary": (0.16, 0.12, 0.20),
            "shorts": (0.14, 0.12, 0.18), "accent": (0.98, 0.36, 0.12), "glove": (0.92, 0.32, 0.10),
            "boots": (0.18, 0.14, 0.20), "trim": (0.98, 0.72, 0.22), "hair": (0.16, 0.12, 0.16),
        },
    },
    # 16. Phantom (Balanced)
    {
        "id": "phantom", "name": "Phantom", "shirtless": False, "headband_tails": True, "hood": True, "crest": False,
        "dims": scale_dims(DIMS_BALANCED, torso_d=0.31, shoulder_w=0.32),
        "palette": {
            "skin": (0.76, 0.68, 0.66), "primary": (0.14, 0.16, 0.26), "secondary": (0.08, 0.09, 0.16),
            "shorts": (0.09, 0.10, 0.18), "accent": (0.66, 0.32, 0.98), "glove": (0.48, 0.20, 0.88),
            "boots": (0.09, 0.10, 0.18), "trim": (0.82, 0.88, 1.00), "hair": (0.86, 0.90, 0.98),
        },
    },
]


if __name__ == "__main__":
    for fighter in FIGHTERS:
        build_fighter(fighter)

