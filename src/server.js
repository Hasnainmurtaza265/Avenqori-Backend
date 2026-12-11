require('dotenv').config();
const express=require('express'); const http=require('http'); const cors=require('cors');
const {Server}=require('socket.io'); const mongoose=require('mongoose');
const routes=require('./routes'); const {verifySocket}=require('./middleware');
const app=express(); const server=http.createServer(app);
const origins=(process.env.CLIENT_ORIGINS||'http://localhost:5173,http://localhost:5174,http://localhost:5175').split(',');
app.use(cors({origin:(origin,cb)=>!origin||origins.includes(origin)?cb(null,true):cb(new Error('Origin not allowed')),credentials:true}));
app.use(express.json({limit:'5mb'}));
const io=new Server(server,{cors:{origin:origins,credentials:true}});
io.use(verifySocket);
io.on('connection',socket=>{
 socket.on('chat:join',async room=>{try{const {Booking}=require('./models');const permitted=await Booking.exists({meetingRoom:room,$or:[{student:socket.user.id},{trainer:socket.user.id}]});if(!permitted)return socket.emit('error:message','You are not a participant in this chat');socket.join(`chat:${room}`)}catch(e){socket.emit('error:message',e.message)}});
 socket.on('chat:message',async data=>{try{const {Booking,Message}=require('./models');const room=String(data.room||'');const text=String(data.text||'').trim();const permitted=await Booking.exists({meetingRoom:room,$or:[{student:socket.user.id},{trainer:socket.user.id}]});if(!permitted)return socket.emit('error:message','You are not a participant in this chat');if(!text||text.length>5000)return socket.emit('error:message','Message text is required and must be under 5000 characters');const doc=await Message.create({room,sender:socket.user.id,text,attachments:data.attachments||[]});io.to(`chat:${room}`).emit('chat:message',await doc.populate('sender','name role avatar'));}catch(e){socket.emit('error:message',e.message)}});
 socket.on('call:join',async({room})=>{try{
   const {Booking}=require('./models');room=String(room||'');
   const rows=await Booking.find({meetingRoom:room,status:{$in:['accepted','rescheduled']}});
   if(!rows.length||!rows.some(b=>String(b.student)===socket.user.id||String(b.trainer)===socket.user.id))return socket.emit('error:message','You are not authorized for this accepted meeting');
   const user=await require('./models').User.findById(socket.user.id).select('name avatar role');
   const max=Number(process.env.VIDEO_MAX_PARTICIPANTS||6);
   const roomName=`call:${room}`;const members=await io.in(roomName).fetchSockets();
   if(members.length>=max)return socket.emit('error:message',`This class has reached its ${max}-participant limit`);
   const peers=members.map(s=>({peerId:s.id,userId:s.user.id,name:s.data.callUser?.name||'Participant',avatar:s.data.callUser?.avatar||'',role:s.data.callUser?.role||''}));
   socket.join(roomName);socket.data.callRoom=room;socket.data.callUser={name:user?.name||'Participant',avatar:user?.avatar||'',role:user?.role||''};
   socket.emit('call:joined',{peers,maxParticipants:max});
   socket.to(roomName).emit('call:participant-joined',{peerId:socket.id,userId:socket.user.id,name:user?.name||'Participant',avatar:user?.avatar||'',role:user?.role||''});
 }catch(e){socket.emit('error:message',e.message)}});
 socket.on('call:signal',async({room,peerId,signal})=>{try{
   const {Booking}=require('./models');const permitted=await Booking.exists({meetingRoom:String(room),status:{$in:['accepted','rescheduled']},$or:[{student:socket.user.id},{trainer:socket.user.id}]});
   if(!permitted||!peerId||!io.sockets.sockets.get(peerId)?.rooms.has(`call:${room}`))return socket.emit('error:message','Not authorized to signal this meeting participant');
   io.to(peerId).emit('call:signal',{peerId:socket.id,signal});
 }catch(e){socket.emit('error:message',e.message)}});
 socket.on('call:leave',({room}={})=>{const active=String(room||socket.data.callRoom||'');if(active){socket.to(`call:${active}`).emit('call:peer-left',{peerId:socket.id});socket.leave(`call:${active}`);socket.data.callRoom=null;}});
 socket.on('disconnect',()=>{const active=socket.data.callRoom;if(active)socket.to(`call:${active}`).emit('call:peer-left',{peerId:socket.id});});
});
app.set('io',io); app.use('/api',routes);
app.get('/health',(req,res)=>res.json({ok:true,service:'avenqori-api',db:mongoose.connection.readyState===1?'connected':'disconnected'}));
app.use((err,req,res,next)=>res.status(err.status||500).json({message:err.message||'Server error'}));
const port=process.env.PORT||4000;
mongoose.connect(process.env.MONGO_URI||'mongodb://127.0.0.1:27017/avenqori').then(()=>server.listen(port,()=>console.log(`Avenqori API listening on ${port}`))).catch(err=>{console.error('MongoDB connection failed:',err.message);process.exit(1)});
