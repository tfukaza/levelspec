"""Fitted saloon seating, dimensioned in metres in the seat's local frame."""
import math

from mathutils import Vector


# Extra samples at each seam capture the slight tension groove in the foam.
CROSS = (-1, -.94, -.82, -.72, -.68, -.64, -.43, -.20, 0, .20, .43, .64, .68, .72, .82, .94, 1)
LENGTH = (-1, -.96, -.82, -.62, -.36, -.12, .16, .42, .64, .82, .94, 1)


def back_grab(mesh,name,bounds,z,material,group):
    """One bent U-tube anchored at the two steel backrest straps."""
    x0,x1,y0,_ = bounds
    left,right=x0+.071,x1-.071
    y=y0-.008
    top=z+.887
    radius=.034
    path=[(left,z+.367)]
    for cx, start in ((left+radius,180),(right-radius,90)):
        for i in range(7):
            a=math.radians(start-i*15)
            path.append((cx+radius*math.cos(a),top-radius+radius*math.sin(a)))
    path.append((right,z+.367))
    path=[Vector((x,y,h)) for x,h in path]
    vertices,faces=[],[]
    for k,center in enumerate(path):
        tangent=(path[min(k+1,len(path)-1)]-path[max(k-1,0)]).normalized()
        side=Vector((0,1,0))
        normal=tangent.cross(side)
        for i in range(14):
            a=i*math.tau/14
            vertices.append(center+.0115*(normal*math.cos(a)+side*math.sin(a)))
            if k:
                n=(i+1)%14
                faces.append(((k-1)*14+i,(k-1)*14+n,k*14+n,k*14+i))
    rail = mesh(name+" bent rear grab rail",vertices,faces,material,group,smooth=True)
    layers = rail.data.uv_layers.new(name="Finish UV")
    distances = [0.]
    for start, end in zip(path, path[1:]):
        distances.append(distances[-1] + (end - start).length)
    for loop in rail.data.loops:
        ring, corner = divmod(loop.vertex_index, 14)
        arc = min(corner, 14 - corner) * math.tau * .0115 / 14
        layers.data[loop.index].uv = (distances[ring] / .20, .25 + arc / .20)
    rail["bent_tube_uv"] = True


def outline(u, v, half_width, half_length, radius):
    # Contract each corner to a quarter circle; straight runs keep their
    # width, even on the short longitudinal seats.
    tip = max(0, abs(v) * half_length - (half_length - radius))
    inset = radius - math.sqrt(max(0, radius * radius - tip * tip))
    return u * (half_width - inset), v * half_length


def upholstery(mesh, name, group, pad, piping, width, length, point, back=False):
    half_width, half_length = width / 2, length / 2
    radius = .048 if back else .052
    vertices, faces, uv_faces = [], [], []
    top = []

    def contour_height(u, v):
        edge = abs(u)
        channel = .0048 * math.exp(-((edge - .68) / .038) ** 2)
        if back:
            # Centre lumbar pad, narrow side support and a thin top reveal.
            lumbar = .020 * math.exp(-((v + .27) / .53) ** 2)
            return .035 + lumbar + .020 * edge ** 2 - .013 * edge ** 9 - .010 * abs(v) ** 5 - channel
        basin = .019 * math.exp(-((v + .23) / .58) ** 2) * (1 - edge ** 2)
        return .068 + .022 * edge ** 3 - .017 * edge ** 9 - basin - .015 * max(0, v) ** 5 - channel

    for v in LENGTH:
        row = []
        for u in CROSS:
            x, y = outline(u, v, half_width, half_length, radius)
            row.append(len(vertices))
            vertices.append(point(x, y, contour_height(u, v)))
        top.append(row)

    def uv(i, j):
        x, y = outline(CROSS[i], LENGTH[j], half_width, half_length, radius)
        return x / .27, y / .27

    for j in range(len(LENGTH) - 1):
        for i in range(len(CROSS) - 1):
            corners = ((i,j), (i+1,j), (i+1,j+1), (i,j+1))
            faces.append(tuple(top[b][a] for a,b in corners))
            uv_faces.append([uv(a,b) for a,b in corners])

    last_x, last_y = len(CROSS)-1, len(LENGTH)-1
    border = ([(i,0) for i in range(last_x)] + [(last_x,j) for j in range(last_y)]
              + [(i,last_y) for i in range(last_x,0,-1)] + [(0,j) for j in range(last_y,0,-1)])
    ring = [top[j][i] for i,j in border]
    weld = []
    for inset, drop in ((.004, .009), (.005, .02), (-.002, None)):
        lower = []
        for i,j in border:
            u,v = CROSS[i], LENGTH[j]
            x,y = outline(u,v,half_width+inset,half_length+inset,radius)
            h = .004 if drop is None else contour_height(u,v)-drop
            lower.append(len(vertices))
            vertices.append(point(x,y,h))
            if drop == .009:
                weld.append(Vector(vertices[-1]))
        distance = 0.
        for k in range(len(border)):
            n = (k+1) % len(border)
            span = (Vector(vertices[ring[n]])-Vector(vertices[ring[k]])).length
            faces.append((ring[k],ring[n],lower[n],lower[k]))
            depth = (Vector(vertices[ring[k]])-Vector(vertices[lower[k]])).length
            uv_faces.append([(distance/.40,0),((distance+span)/.40,0),
                             ((distance+span)/.40,-depth/.40),(distance/.40,-depth/.40)])
            distance += span
        ring = lower
    faces.append(tuple(reversed(ring)))
    uv_faces.append([(i/last_x,j/last_y) for i,j in reversed(border)])
    obj = mesh(name,vertices,faces,pad,group,smooth=True)
    # The mesh helper reconciles face winding. Associate UVs by vertex so
    # both the seat face and the back face keep one continuous cloth grain.
    # Use the same UV layer name as the sheets and floor when Blender joins
    # the complete saloon collection for the game export.
    layer = obj.data.uv_layers.new(name="Finish UV")
    obj["tailored_upholstery_uv"] = True
    for polygon, indices, coords in zip(obj.data.polygons, faces, uv_faces):
        by_vertex = dict(zip(indices,coords))
        for loop_index in polygon.loop_indices:
            layer.data[loop_index].uv = by_vertex[obj.data.loops[loop_index].vertex_index]

    # One sewn cord follows the actual tailored edge, including each corner.
    tube_vertices, tube_faces = [], []
    thickness_axis = Vector(point(0,0,1))-Vector(point(0,0,0))
    for k,center in enumerate(weld):
        tangent = (weld[(k+1)%len(weld)] - weld[k-1]).normalized()
        outward = tangent.cross(thickness_axis).normalized()
        vertical = outward.cross(tangent).normalized()
        for s in range(6):
            angle = s*math.tau/6
            tube_vertices.append(center+.0035*(vertical*math.cos(angle)+outward*math.sin(angle)))
            tube_faces.append((k*6+s,k*6+(s+1)%6,((k+1)%len(weld))*6+(s+1)%6,((k+1)%len(weld))*6+s))
    mesh(name+" sewn welt",tube_vertices,tube_faces,piping,group,smooth=True)


def fit_seat(mesh, name, bounds, z, orientation, shell, pad, piping, metal, group):
    x0,x1,y0,y1 = bounds
    cx,cy = (x0+x1)/2,(y0+y1)/2
    if orientation == "forward":
        width, depth, back_plane = x1-x0, y1-y0, y0+.044-cy
        def place(u,v,h): return (cx+u,cy+v,z+h)
    elif orientation == "west":
        width, depth, back_plane = y1-y0, x1-x0, -1.165-cx
        def place(u,v,h): return (cx+v,cy-u,z+h)
    else:
        width, depth, back_plane = y1-y0, x1-x0, cx-1.165
        def place(u,v,h): return (cx-v,cy+u,z+h)

    # Pressed laminate pan, with a thin exposed rim and a returned front lip.
    loop = []
    for sx,sy,start in ((1,1,0),(-1,1,90),(-1,-1,180),(1,-1,270)):
        for i in range(5):
            theta=math.radians(start+i*22.5)
            loop.append((sx*(width/2-.062)+.062*math.cos(theta),
                         sy*(depth/2-.062)+.062*math.sin(theta)))
    vertices,faces=[],[]
    for ix,(scale,h) in enumerate(((.965,.355),(.993,.365),(1,.385),(.995,.393))):
        for k,(u,v) in enumerate(loop):
            front=max(v/(depth/2),0)
            vertices.append(place(u*scale,v*scale,h-.008*front**3))
            if ix:
                lower=(ix-1)*len(loop)
                n=(k+1)%len(loop)
                faces.append((lower+k,lower+n,lower+n+len(loop),lower+k+len(loop)))
    faces.extend((tuple(reversed(range(len(loop)))),tuple(range(3*len(loop),4*len(loop)))))
    mesh(name+" pressed ash rim",vertices,faces,shell,group)
    upholstery(mesh,name+" fitted seat squab",group,pad,piping,width-.054,depth-.054,
               lambda u,v,h:place(u,v,.390+h))
    def back_point(u,v,h):
        # The top tips back three degrees. The supporting plate meets the
        # rear of the insert; its lower edge clears the removable seat pad.
        taper = 1-.042*(abs(v)/.145)**2
        return place(u*taper,back_plane+h-v*.055,.639+v)
    upholstery(mesh,name+" fitted lumbar pad",group,pad,piping,width-.105,.287,back_point,back=True)

    for sign in (-1,1):
        # A folded retainer wraps the front lip and returns under the pan.
        x = sign*(width/2-.095)
        edge = depth/2
        profile = ((edge-.042,.351),(edge+.001,.351),(edge+.001,.383),(edge-.011,.391),
                   (edge-.014,.387),(edge-.003,.380),(edge-.003,.356),(edge-.042,.356))
        verts=[place(x+du,v,h) for du in (-.012,.012) for v,h in profile]
        n=len(profile)
        strips=[(i,(i+1)%n,(i+1)%n+n,i+n) for i in range(n)]
        strips.extend((tuple(reversed(range(n))),tuple(range(n,2*n))))
        mesh(name+" spring steel lip clip",verts,strips,metal,group)

        # Bent fixing straps run below the shell and up its rear face; the
        # back panel bolts to them independently of the removable foam insert.
        x = sign*(width/2-.071)
        y = back_plane-.041
        profile = ((y-.006,.342),(y+.082,.342),(y+.082,.351),(y+.004,.351),
                   (y+.004,.545),(y-.006,.545))
        n = len(profile)
        verts = [place(x+du,v,h) for du in (-.016,.016) for v,h in profile]
        faces = [(i,(i+1)%n,(i+1)%n+n,i+n) for i in range(n)]
        faces.extend((tuple(reversed(range(n))),tuple(range(n,2*n))))
        mesh(name+" rear backrest fixing strap",verts,faces,metal,group)
