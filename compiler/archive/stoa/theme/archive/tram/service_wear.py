"""Paint and passenger-contact wear, charted against the physical vehicle in metres."""
from pathlib import Path
import math
import tempfile

import bpy
import numpy as np

from finishes import write_png


# Author UVs against this layout, with two samples per axis per layout unit.
# Matching chart aspect to the developed metal keeps abrasion and droplets
# the same shape on the sill, main sheets, roof and small hardware.
SIZE = (1024, 512)
SAMPLES = 2
# Pixel rectangles are top-down, with independent bays for the different substrates.
LOWER = ((0,0,744,110), (744,0,1024,110))
UPPER = ((0,110,744,276), (744,110,1024,276))
CROWN = (0,276,736,298)
ROOF = (0,298,400,433)
DOOR = (400,298,596,433)
UPPER_DOOR = (596,298,792,433)
HATCH = (792,298,950,433)
THRESHOLD = (0,433,660,450)
GRAB = (660,433,755,487)


def smooth(a, b, x):
    t = np.clip((x-a)/(b-a), 0, 1)
    return t*t*(3-2*t)


def field(shape, cells, rng):
    """A seeded smooth field with independent physical grain along each axis."""
    ny,nx = cells
    y,x = np.indices(shape)
    x = x*nx/shape[1]
    y = y*ny/shape[0]
    i,j = x.astype(int),y.astype(int)
    a,b = smooth(0,1,x-i),smooth(0,1,y-j)
    grid=rng.uniform(-1,1,(ny+1,nx+1))
    return (1-b)*((1-a)*grid[j,i]+a*grid[j,i+1])+b*((1-a)*grid[j+1,i]+a*grid[j+1,i+1])


def oxide_luminance():
    """Read the same oxide sample used by the Kowloon steel MaterialSpec."""
    path = Path(__file__).resolve().parents[8] / "crates/engine/src/materialspec/assets/images/rust.png"
    image = bpy.data.images.load(str(path), check_existing=False)
    try:
        pixels = np.empty(len(image.pixels), dtype=np.float32)
        image.pixels.foreach_get(pixels)
        pixels = pixels.reshape(image.size[1], image.size[0], 4)
        return np.sqrt(pixels[:, :, :3] @ np.array([.2126, .7152, .0722], dtype=np.float32))
    finally:
        bpy.data.images.remove(image)


# Developed chart dimensions in metres. Pattern frequency and the height
# gradient use these dimensions independently of the allocated texel density.
DIMENSIONS = {
    "door": (1.23, .836), "upper-door": (1.23, .836),
    "threshold": (2.596, .063), "grab": (.162, np.pi * .029),
    "hatch": (.348, .299), "crown": (7.24, .192), "roof": (6.60, 2.22),
}


def islands(x, y, spacing, rng, broad=False):
    """Scattered irregular drops in a metric lattice, with different centres and radii."""
    angle = rng.uniform(.31,2.9)
    gx = (x*np.cos(angle) + y*np.sin(angle))/spacing
    gy = (y*np.cos(angle) - x*np.sin(angle))/spacing
    ix, iy = np.floor(gx).astype(int), np.floor(gy).astype(int)
    ix -= ix.min()
    iy -= iy.min()
    shape = (iy.max()+1, ix.max()+1)
    dx = (gx % 1) - rng.uniform(.22, .78, shape)[iy, ix]
    dy = (gy % 1) - rng.uniform(.20, .80, shape)[iy, ix]
    radius = rng.uniform(.07, .29 if broad else .20, shape)[iy, ix]
    shape_distance = np.sqrt(dx*dx + (dy*1.13)**2)
    density = rng.uniform(-.42, 1, shape)[iy, ix]
    return (1-smooth(radius*.68, radius+.055, shape_distance)) * np.maximum(0,density)


def make_panel(rect, kind, seed, oxide_image, *, end=False, upper=False):
    left,top,right,bottom = rect
    shape = (bottom-top, right-left)
    v,u = (np.indices(shape)+.5) / np.asarray(shape)[:,None,None]
    if kind == "body":
        width, height = (2.78 if end else 7.24), (1.61 if upper else 1.06)
    else:
        width, height = DIMENSIONS[kind]
    x, y = u*width, v*height
    pixel = max(width/shape[1], height/shape[0])
    rng = np.random.default_rng(seed)

    def noise(scale):
        return field(shape, (max(1, round(height/scale)), max(1, round(width/scale))), rng)

    # The red fleet finish contains aluminium flake. Represent its unresolved
    # metallic pigment in the existing roughness/metalness atlas. Keep exposed
    # steel, primer and deposits physically distinct from the intact paint.
    broad, flake, grit = noise(.22), noise(.027), noise(.010)
    roughness = .35 + .016*broad
    metalness = np.full(shape, .025)
    if kind in ("body", "door", "upper-door", "hatch"):
        roughness = .28 + .019*broad
        metalness[:] = .50
    elif kind in ("roof", "crown"):
        roughness = .34 + .019*broad
        metalness[:] = .66
    relief = np.zeros(shape)
    color = np.empty((*shape,3))
    color[:] = (166,54,42)

    formed = kind in ("body", "door", "upper-door", "hatch", "crown", "roof")
    if formed:
        # Shallow strokes in the long direction of the pressed sheet break up
        # sky reflections. Use an independent seed to retain all existing chips.
        grain = field(shape, (max(2, round(height/.066)), max(2, round(width/.54))),
                      np.random.default_rng(seed+2311))
        relief += .00078*grain
        roughness += .012*grain

    def folded_lip(distance, width, depth):
        # The press bends away from the field at the last few millimetres.
        # Lower roughness at the tip leaves a narrow specular catch. The
        # albedo is deliberately continuous across that bend.
        nonlocal relief, roughness
        bend = 1-smooth(0, width, np.abs(distance))
        relief -= depth*bend
        roughness -= .115*bend

    def layer(tint, mask):
        blend = np.clip(mask,0,1)[...,None]
        color[:] = color*(1-blend) + tint*blend

    def chip(mask, aged=.5):
        # Stepped paint/primer/steel interfaces; only an old exposed patch
        # holds oxide. Its rough, nonconductive collar surrounds burnished steel.
        nonlocal roughness, metalness, relief
        shoulder = smooth(.12,.42,mask)
        bare = smooth(.50,.76,mask)
        oxide = bare * aged * smooth(-.56,.32,flake + .24*grit)
        bright = bare*(1-oxide)
        layer((108,76,65), shoulder)
        layer((129,137,137), bare)
        layer(oxide_color, oxide)
        roughness = roughness*(1-shoulder) + .63*shoulder
        roughness = roughness*(1-bare) + (.29+.07*flake)*bare
        roughness += .55*oxide
        metalness = metalness*(1-shoulder) + .012*shoulder + .86*bright
        relief -= .00036*shoulder + .00023*bare
        relief += .00028*oxide

    # The original study samples this image at two repeats per metre. It
    # appears only inside damaged areas, leaving the new enamel hue intact.
    angle = rng.uniform(0, 2*np.pi)
    ox = 2*(x*np.cos(angle)-y*np.sin(angle)) + rng.random()
    oy = 2*(x*np.sin(angle)+y*np.cos(angle)) + rng.random()
    h,w = oxide_image.shape
    tone = np.clip(1.7*oxide_image[(oy*h).astype(int)%h,(ox*w).astype(int)%w],0,1)
    oxide_color = np.array((48,31,24)) + tone[...,None]*np.array((86,43,24))

    if kind == "body":
        s = x - width/2
        z = (4.34 if upper else 1.392) - y
        for fold in ((2.75, 3.47, 4.31) if upper else (.67, 1.37)):
            folded_lip(z-fold, .014, .0017)
        if not upper:
            layer((109,46,41), 1-smooth(.653,.669,z))
        if not end:
            # The skin on either side of the fixed saloon bay is a separately
            # fitted sheet. Its tight butt joint and shallow formed shoulder
            # catch a grazing highlight around a nearly planar enamel field.
            foot = 3.646 if upper else .68
            top = 4.308 if upper else 1.37
            fitted = smooth(foot,foot+.009,z)*(1-smooth(top-.012,top,z))
            for index,station in enumerate((-2.473,2.473)):
                dist = s-station
                gap = (1-smooth(.0007,.0046,np.abs(dist)))*fitted
                shoulder = np.exp(-((dist-.012)/.018)**2)*fitted
                relief -= .00065*gap + .00062*shoulder
                layer((95,54,43), .57*gap)
                roughness += .14*gap-.045*shoulder
                bay = (smooth(station+.003,station+.010,s) *
                       (1-smooth(station+.55,station+.58,s)) * fitted)
                layer((156+index*12,51+index*9,39+index*9),.41*bay)
                roughness += (.025 if index else -.022)*bay
                # Two captive countersunk quarter-turns attach this narrow
                # panel near its corners. Slots remain bright at the rim.
                for head_z in (foot+.055,top-.041):
                    cx = station + (.023 if index else -.023)
                    d = np.hypot(s-cx,z-head_z)
                    ring = (1-smooth(.005,.012,d))*fitted
                    relief -= .00045*ring
                    layer((99,87,72),.60*ring)
                    face = (1-smooth(.004,.008,d))*fitted
                    layer((144,148,137),face*.71)
                    metalness += .68*face
                    roughness -= .12*face
                    slot = (1-smooth(.001,.0038,abs(z-head_z-(s-cx)*.41)))*face
                    layer((56,52,44),slot*.89)
        if upper and not end:
            repair = (smooth(2.60,2.607,s)*(1-smooth(3.047,3.054,s))
                      *smooth(3.641,3.648,z)*(1-smooth(4.262,4.269,z)))
            layer((149,48,38),repair)
            roughness -= .07*repair
        level = 4.31 if upper else 1.37
        origins = (-.97,-.662,.662,.97) if end else (-2.363,-1.547,-.616,.616,1.547,2.363)
        for origin in origins:
            depth = level-z
            length = rng.uniform(.13,.43)
            lateral = origin + rng.uniform(-.017,.017)
            spine = lateral + .009*np.sin(depth*11 + lateral) + .0026*flake
            # A wide washed fan, narrow silty edge and broken terminal bead.
            # Water largely clears the centre, instead of painting a black stripe.
            path = s-spine
            flow = smooth(-pixel,.015,depth) * (1-smooth(length*.50,length,depth))
            spread = .012+.009*np.exp(-np.maximum(depth,0)/.045)
            fan = np.exp(-(path/spread)**2)*flow
            gap = 1-smooth(.005,.027,abs(depth-.53*length))
            rim = np.exp(-((path-spread*.67)/(.004+pixel*.6))**2)*flow*(1-.89*gap)
            left_edge = np.exp(-((path+spread*.62)/(.003+pixel*.5))**2)
            residue = left_edge*flow*smooth(-.30,.26,flake)*(1-smooth(.18,.56,depth/length))
            terminal = np.exp(-((s-spine-.004)/(.003+pixel*.45))**2-((depth-length*.79)/.010)**2)
            layer((105,82,62), .17*fan+.40*rim)
            layer((162,133,99), .31*residue+.34*terminal)
            roughness += .042*fan+.095*rim+.085*residue
            metalness *= 1-np.clip(.14*fan+.43*rim+.48*residue,0,1)
        if not upper:
            wheel = np.ones(shape)*.57 if end else .22+.78*np.exp(-((abs(s)-2.51)/.64)**2)
            height_line = .55+.22*wheel+.022*broad
            throw = wheel*(1-smooth(height_line-.16,height_line+.11,z))
            dried = islands(x,y,.017,rng,True) + .46*islands(x,y,.039,rng)
            layer((124,110,93), throw*(.29+.56*dried+.05*flake))
            roughness += throw*(.12+.30*dried)
            metalness *= 1-throw*np.clip(.29+.56*dried,0,1)
            relief += .00018*throw*dried
            # A low sill and a few maintenance-tool strikes catch road grit.
            # Chips track the folded lip and the foot of the cab joint.
            lip = (1-smooth(.001,.010,abs(z-.675)+.0035*grit))
            panel_joint = np.abs(np.abs(s)-(1.04 if end else 3.057))
            joint = (1-smooth(.001,.016,panel_joint+.005*grit))*(
                1-smooth(.018,.095,abs(z-.765)))
            activity = smooth(-.10,.56,flake*.64+broad*.46+grit*.25)
            chipped = np.maximum(.91*lip*activity,joint*activity)
            for anchor in ((-.91,.70),(.84,.73)) if end else ((-2.93,.762),(2.96,.735),(1.65,.656)):
                for _ in range(5):
                    px = anchor[0]+rng.uniform(-.080,.080)
                    pz = anchor[1]+rng.uniform(-.037,.037)
                    half = rng.uniform(.012,.072)
                    slope = rng.uniform(-.34,.22)
                    dist = abs(z-pz-(s-px)*slope)
                    abrasion = (1-smooth(.34,1,abs(s-px)/half))*(
                        1-smooth(.001,.0045+pixel*.45,dist+.0022*grit))
                    chipped = np.maximum(chipped, abrasion*(.79+.28*flake))
            chip(chipped, aged=.76)
    elif kind in ("door","upper-door"):
        from_foot = height-y
        folded_lip(np.minimum(y,from_foot), .012, .00125)
        street = kind == "door"
        sill = 1-smooth(.006,.24 if street else .047,from_foot+.013*broad)
        layer((125,109,90), sill*(.17+.34*islands(x,y,.031,rng)))
        roughness += .18*sill
        metalness *= 1-.29*sill
        scratches = np.zeros(shape)
        for _ in range(27 if street else 9):
            cx = rng.uniform(.07,width-.07)
            cy = rng.uniform(.019,.25 if street else .053)
            half = rng.uniform(.008,.047 if street else .025)
            slope = rng.uniform(-.55,.24)
            stroke = (1-smooth(.30,1,abs(x-cx)/half))*(1-smooth(.0006,.0035+pixel*.3,
                abs(from_foot-cy-(x-cx)*slope)+.0018*grit))
            scratches = np.maximum(scratches, stroke*(.86+.24*flake))
        edge = (1-smooth(.002,.010,from_foot+.0012*grit))*smooth(-.18,.54,flake+.31*broad)
        chip(np.maximum(edge,.94*scratches),aged=.21)
    elif kind == "hatch":
        color[:] = (176,62,47)
        # Paint breaks where a wrench or screwdriver rides the actual fasteners.
        # Each partial witness ring has a different start and finish.
        wear = np.zeros(shape)
        for cx in (.029,width-.029):
            for cy in (.024,height-.024):
                d = np.hypot(x-cx,y-cy)
                angle = np.arctan2(y-cy,x-cx) + rng.uniform(-np.pi,np.pi)
                wrench = (1-smooth(.0007,.0036,abs(d-.011)+.0016*grit))*smooth(-.25,.60,np.sin(angle))
                wear = np.maximum(wear,wrench)
        mouth = abs(y-(height-.054))
        wear = np.maximum(wear,(1-smooth(.0008,.0043,mouth+.0016*grit))
                          * np.exp(-((x-width*.48)/.060)**4)*smooth(-.32,.28,flake))
        gap = np.minimum.reduce([x,width-x,y,height-y])
        folded_lip(gap, .008, .00085)
        layer((93,57,41),.29*(1-smooth(.001,.006,gap)))
        edge = (1-smooth(.0009,.0045,gap+.001*grit))*smooth(-.20,.58,flake+.46*broad)
        chip(np.maximum(edge,wear),aged=.53)
    elif kind == "crown":
        color[:] = (215,203,178)
        folded_lip(y-(6.182-6.124), .010, .0011)
        gutter = smooth(.72,.99,v+.024*flake)*(.31+.13*broad)
        layer((126,124,108),gutter)
        roughness += .21*gutter
        metalness *= 1-gutter
    elif kind == "roof":
        color[:] = (215,203,178)
        rx,ry = y-height/2,x-width/2
        deposit=np.zeros(shape)
        for cx,cy,sx,sy in ((0,0,.48,.67),(.73,.69,.25,.44),(-.69,-.68,.19,.43)):
            deposit+=np.exp(-((rx-cx)/sx)**4-((ry-cy)/sy)**4)
        dust=np.clip(deposit*(.29+.08*broad+.08*flake),0,.48)
        layer((120,108,92),dust)
        roughness += .28*dust
        metalness *= 1-dust
    elif kind == "threshold":
        color[:] = (211,158,67)
        contact = .24+.72*np.exp(-((u-.46)/.31)**2)
        outer = 1-smooth(.002,.017,y+.002*grit)
        dulled = contact*(.13+.26*outer+.23*flake)
        layer((171,147,90),dulled)
        chip(contact*np.clip(.15+.96*outer+.50*flake+.26*grit,0,1), aged=.15)
    elif kind == "grab":
        color[:] = (55,93,81)
        worn=np.exp(-((u-.51)/.27)**4)*(.70+.12*broad+.09*flake)
        layer((119,123,107),worn*.70)
        roughness = .45-.26*worn
        metalness = .06+.44*worn

    if formed:
        # Keep the bright fleet red and champagne paint warm. A little slate
        # blue in the dark base coat also cools the recessed joints and chips.
        dark = 1-smooth(70, 171, np.max(color, axis=2))
        color += dark[...,None]*np.array((-3.0, .6, 8.0))
        # Long shallow buckles in pressed metal. A few tapered draw creases
        # curve across a patch of sheet; neither pattern enters the paint or
        # the roughness channels. Dimensions below are in metres.
        press = np.random.default_rng(seed+4987)
        phases = press.uniform(0,math.tau,5)
        wave = .0018*np.sin(x*7.2 + 2.8*y + .82*np.sin(4.0*y+phases[0])+phases[1])
        wave += .00215*np.sin(11.8*y + .75*np.sin(x*4.3+phases[2])+phases[3])
        wave += .0007*np.sin(13.2*x - 6.3*y + phases[4])
        for _ in range(max(1, round(width*height*1.6))):
            dx = x-press.uniform(.05,.95)*width
            dy = y-press.uniform(.12,.88)*height
            crease = dy-press.uniform(-.3,.3)*dx-.009*np.sin(8*dx)
            wave -= press.uniform(.0009,.0019)*np.exp(
                -(dx/press.uniform(.14,.38))**2-(crease/press.uniform(.022,.044))**2)
        # The stiffer flanges flatten against the folds. Taper before the side
        # and nose charts meet to avoid a discontinuity around the cab corner.
        side_margin = .18 if end else .54
        panel_ends = smooth(side_margin,side_margin+.13,np.minimum(x,width-x)) if kind=="body" else 1
        relief += wave*panel_ends*smooth(.012,.10,np.minimum(y,height-y))

    # Height is in metres. The slope is independent of chart shape, UV
    # allotment and bake resolution. The PNG rows go down while UV V goes up.
    dy,dx=np.gradient(relief,height/shape[0],width/shape[1])
    n=np.stack((-dx,dy,np.ones(shape)),axis=-1)
    normal=127.5*(1+n/np.linalg.norm(n,axis=-1,keepdims=True))
    orm=np.stack((np.ones(shape),np.clip(roughness,0,1),np.clip(metalness,0,1)),axis=-1)*255
    return color,normal,orm


def wear_material():
    width,height=SIZE
    oxide_image = oxide_luminance()
    atlas=[np.zeros((height*SAMPLES,width*SAMPLES,3),np.uint8) for _ in range(3)]
    charts=[(rect,"body",index,{"end":bool(index%2),"upper":index>=2})
            for index,rect in enumerate(LOWER+UPPER)]
    charts.extend((rect,name,index+113,{}) for index,(name,rect) in enumerate(
        (("door",DOOR),("upper-door",UPPER_DOOR),("threshold",THRESHOLD),("grab",GRAB),
         ("hatch",HATCH),("crown",CROWN),("roof",ROOF))))
    for (l,t,r,b),kind,seed,options in charts:
        l,t,r,b=(coord*SAMPLES for coord in (l,t,r,b))
        maps=make_panel((l,t,r,b),kind,seed,oxide_image,**options)
        for image,patch in zip(atlas,maps):
            image[t:b,l:r]=np.uint8(np.clip(np.rint(patch),0,255))
    mat=bpy.data.materials.new("Stoa Transit • in-service enamel and contact surfaces")
    mat.use_nodes=True
    nodes,links=mat.node_tree.nodes,mat.node_tree.links
    shader=nodes.get("Principled BSDF")
    with tempfile.TemporaryDirectory(prefix="stoa-08-service-") as scratch:
        for i,tag in enumerate(("color","normal","metal-rough")):
            path=Path(scratch)/f"stoa-service-{tag}.png"
            write_png(path,atlas[i])
            image=bpy.data.images.load(str(path),check_existing=False)
            image.colorspace_settings.name="sRGB" if i==0 else "Non-Color"
            image.pack()
            tex=nodes.new("ShaderNodeTexImage")
            tex.image=image
            if i==0:
                links.new(tex.outputs["Color"],shader.inputs["Base Color"])
            elif i==1:
                normal=nodes.new("ShaderNodeNormalMap")
                links.new(tex.outputs["Color"],normal.inputs["Color"])
                links.new(normal.outputs["Normal"],shader.inputs["Normal"])
            else:
                split=nodes.new("ShaderNodeSeparateColor")
                links.new(tex.outputs["Color"],split.inputs["Color"])
                links.new(split.outputs["Green"],shader.inputs["Roughness"])
                links.new(split.outputs["Blue"],shader.inputs["Metallic"])
    return mat


def apply_service_wear(asset):
    material=wear_material()
    exterior=material.copy()
    exterior.name="Stoa Transit • pressed metallic exterior"
    shells=("Tucked underbody","Lower waist and nose","Central painted structure","Upper waist")
    for obj in asset.all_objects:
        if obj.type!="MESH":
            continue
        name=obj.name
        body=name in shells
        crown=name=="Load-bearing ivory roof shoulder"
        roof=name=="Ivory roof deck"
        door=name.endswith(" hardware") and " deck door " in name
        threshold="high visibility threshold" in name
        grip=name.startswith("Triangular strap handle")
        hatch=name.startswith("Separate pressed access hatch") and obj.data.vertices[0].co.y>0
        if not (body or crown or roof or door or threshold or grip or hatch):
            continue
        data=obj.data
        uv=data.uv_layers.active or data.uv_layers.new(name="Finish UV")
        original=[m.name for m in data.materials]
        data.materials.append(material if threshold or grip else exterior)
        vertices=[v.co for v in data.vertices]
        for face in data.polygons:
            if door and original[face.material_index]!="Glazed vermilion enamel":
                continue
            if door and abs(face.normal.x)<.8:
                continue
            if (threshold and abs(face.normal.z)<.8) or (hatch and abs(face.normal.x)<.8):
                continue
            if grip and abs(face.normal.z)>.8:
                continue
            face.material_index=len(data.materials)-1
            end=abs(face.normal.y)>abs(face.normal.x)
            upper=body and face.center.z>2
            terrace=name.startswith("Terrace")
            rect=((UPPER if upper else LOWER)[int(end)] if body else CROWN if crown else ROOF if roof else
                  (UPPER_DOOR if terrace else DOOR) if door else THRESHOLD if threshold else GRAB if grip else HATCH)
            l,t,r,b=rect
            for idx in face.loop_indices:
                co=vertices[data.loops[idx].vertex_index]
                x,y,z=co
                if body:
                    distance=x if end else y
                    if (end and face.normal.y<0) or (not end and face.normal.x<0):
                        distance=-distance
                    u=.5+distance/(2.78 if end else 7.24)
                    v=(4.34-z)/1.61 if upper else (1.392-z)/1.06
                elif door:
                    # Leaf hardware is authored in its closed local position.
                    # The same UV travels with every plug-and-slide animation.
                    u=(abs(y)-.042)/1.23
                    if " rear " in name:
                        u=.17+.78*(1-u)
                    floor=3.50 if terrace else .08
                    v=1-(z-floor-.051)/.836
                elif crown:
                    u=.5+(x if end else y)/7.24
                    v=(6.182-z)/.192
                elif roof:
                    u=.5+y/6.60
                    v=.5+x/2.22
                elif threshold:
                    u=(y+1.298)/2.596
                    v=(x+1.397)/.063
                elif grip:
                    u=z/.162
                    # The profile lives on the local Z axis before the rod is
                    # positioned. Unroll its circumference around the hidden seam.
                    angle=math.atan2(y,x)
                    around=math.atan2(face.center.y,face.center.x)
                    v=.5+(around+math.remainder(angle-around,math.tau))/math.tau
                else:
                    u=(y-2.591)/.348
                    v=(1.069-z)/.299
                u=max(0,min(1,u))
                v=max(0,min(1,v))
                uv.data[idx].uv=((l+1+u*(r-l-2))/SIZE[0],1-(t+1+v*(b-t-2))/SIZE[1])
